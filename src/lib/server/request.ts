export class InvalidRequestBody extends Error {}

/**
 * A request's body as text, without allowing a chunked request to grow without
 * bound: neither `Request.text()` nor `Request.json()` can enforce a byte limit
 * while streaming.
 */
export async function readTextBody(request: Request, maxBytes: number): Promise<string> {
	const declaredBytes = Number(request.headers.get('content-length'));
	if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
		throw new InvalidRequestBody('Request body is too large');
	}
	if (!request.body) throw new InvalidRequestBody('Request body is required');

	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let bytes = 0;
	const parts: string[] = [];
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > maxBytes) {
				await reader.cancel();
				throw new InvalidRequestBody('Request body is too large');
			}
			parts.push(decoder.decode(value, { stream: true }));
		}
		parts.push(decoder.decode());
	} finally {
		reader.releaseLock();
	}
	return parts.join('');
}

/** Parse a JSON object from a body no larger than `maxBytes`. */
export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
	const text = await readTextBody(request, maxBytes);
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw new InvalidRequestBody('Request body must be valid JSON');
	}
	if (typeof body !== 'object' || body === null || Array.isArray(body))
		throw new InvalidRequestBody('Request body must be a JSON object');
	return body;
}
