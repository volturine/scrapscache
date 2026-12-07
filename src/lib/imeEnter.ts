/**
 * True while an input method (Japanese, Chinese, Korean) is still composing.
 * Safari fires `compositionend` before the Enter that confirms a candidate, so
 * `isComposing` is already false by then; that Enter reports keyCode 229.
 */
export function composing(event: KeyboardEvent): boolean {
	return event.isComposing || event.keyCode === 229;
}
