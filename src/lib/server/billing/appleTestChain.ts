// For tests: a certificate chain shaped like the App Store's (a P-384 root and
// intermediate, a P-256 signing certificate, Apple's marker extensions), made
// here with keys of its own, and a signer for payloads under it. The verifier is
// then given this chain's root in place of Apple's.
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { RECEIPT_INTERMEDIATE_OID, RECEIPT_SIGNING_OID } from './apple';

function der(tag: number, ...parts: Uint8Array[]): Buffer {
	const body = Buffer.concat(parts);
	const length =
		body.length < 0x80
			? [body.length]
			: body.length < 0x100
				? [0x81, body.length]
				: [0x82, body.length >> 8, body.length & 0xff];
	return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

function oid(dotted: string): Buffer {
	const [first, second, ...rest] = dotted.split('.').map(Number);
	const bytes = [first * 40 + second];
	for (const arc of rest) {
		const groups = [arc & 0x7f];
		for (let value = arc >> 7; value > 0; value >>= 7) groups.unshift((value & 0x7f) | 0x80);
		bytes.push(...groups);
	}
	return der(0x06, Buffer.from(bytes));
}

const sequence = (...parts: Uint8Array[]) => der(0x30, ...parts);
const name = (commonName: string) =>
	sequence(der(0x31, sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(commonName, 'utf8')))));
const utcTime = (at: number) =>
	der(
		0x17,
		Buffer.from(
			new Date(at)
				.toISOString()
				.replace(/[-:T]/g, '')
				.replace(/\.\d+Z$/, 'Z')
				.slice(2),
			'ascii'
		)
	);
const ECDSA_SHA384 = sequence(oid('1.2.840.10045.4.3.3'));
const extension = (id: string, value: Uint8Array, critical = false) =>
	sequence(oid(id), ...(critical ? [der(0x01, Buffer.from([0xff]))] : []), der(0x04, value));
const CA = extension('2.5.29.19', sequence(der(0x01, Buffer.from([0xff]))), true);
/** Apple's marker extensions carry a NULL. */
const marker = (id: string) => extension(id, Buffer.from([0x05, 0x00]));

let serial = 1;

function certificate(options: {
	subject: string;
	issuer: string;
	key: KeyObject;
	signer: KeyObject;
	from: number;
	to: number;
	extensions: Buffer[];
}): Buffer {
	const tbs = sequence(
		der(0xa0, der(0x02, Buffer.from([2]))),
		der(0x02, Buffer.from([(serial += 1)])),
		ECDSA_SHA384,
		name(options.issuer),
		sequence(utcTime(options.from), utcTime(options.to)),
		name(options.subject),
		options.key.export({ type: 'spki', format: 'der' }),
		der(0xa3, sequence(...options.extensions))
	);
	const signature = sign('sha384', tbs, options.signer);
	return sequence(tbs, ECDSA_SHA384, der(0x03, Buffer.from([0]), signature));
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type TestChainOptions = {
	/** The signing certificate's marker; null leaves it out. */
	leafOid?: string | null;
	intermediateOid?: string | null;
	/** When the signing certificate starts and stops being valid. */
	leafFrom?: number;
	leafTo?: number;
};

export function appleTestChain(options: TestChainOptions = {}) {
	const now = Date.now();
	const rootKeys = generateKeyPairSync('ec', { namedCurve: 'P-384' });
	const intermediateKeys = generateKeyPairSync('ec', { namedCurve: 'P-384' });
	const leafKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const leafOid = options.leafOid === undefined ? RECEIPT_SIGNING_OID : options.leafOid;
	const intermediateOid =
		options.intermediateOid === undefined ? RECEIPT_INTERMEDIATE_OID : options.intermediateOid;
	const root = certificate({
		subject: 'Test Root',
		issuer: 'Test Root',
		key: rootKeys.publicKey,
		signer: rootKeys.privateKey,
		from: now - 3650 * DAY_MS,
		to: now + 3650 * DAY_MS,
		extensions: [CA]
	});
	const intermediate = certificate({
		subject: 'Test Intermediate',
		issuer: 'Test Root',
		key: intermediateKeys.publicKey,
		signer: rootKeys.privateKey,
		from: now - 1000 * DAY_MS,
		to: now + 1000 * DAY_MS,
		extensions: [CA, ...(intermediateOid ? [marker(intermediateOid)] : [])]
	});
	const leaf = certificate({
		subject: 'Test Signing',
		issuer: 'Test Intermediate',
		key: leafKeys.publicKey,
		signer: intermediateKeys.privateKey,
		from: options.leafFrom ?? now - 100 * DAY_MS,
		to: options.leafTo ?? now + 100 * DAY_MS,
		// A certificate for another purpose still has extensions, only not the marker.
		extensions: [marker(leafOid ?? '1.2.840.113635.100.6.99')]
	});
	const chain = [leaf, intermediate, root];

	/** A JWS of `payload` as the App Store would sign it; `header` overrides what it says of itself. */
	function signed(
		payload: Record<string, unknown>,
		header: Record<string, unknown> = {},
		key: KeyObject = leafKeys.privateKey
	): string {
		const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
		const unsigned = `${encode({
			alg: 'ES256',
			x5c: chain.map((entry) => entry.toString('base64')),
			...header
		})}.${encode(payload)}`;
		const signature = sign('sha256', Buffer.from(unsigned, 'ascii'), {
			key,
			dsaEncoding: 'ieee-p1363'
		});
		return `${unsigned}.${signature.toString('base64url')}`;
	}

	return {
		roots: [new Uint8Array(root)] as readonly Uint8Array[],
		chain,
		signed,
		/** A key that is not the signing certificate's. */
		otherKey: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
	};
}
