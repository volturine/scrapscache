/**
 * Whether a PDF shows inside a frame. WebKit holds the framed file to the page's own
 * `frame-ancestors 'none'` and leaves it blank; phone Chrome has no viewer to put there.
 */
export function canFramePdf(): boolean {
	return !('GestureEvent' in window) && navigator.pdfViewerEnabled !== false;
}

/** True on macOS and iOS, where text shortcuts use Cmd instead of Ctrl. */
export function isApplePlatform(): boolean {
	if (typeof navigator === 'undefined') return false;
	return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}
