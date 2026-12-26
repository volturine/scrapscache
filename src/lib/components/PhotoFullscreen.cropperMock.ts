import { vi } from 'vitest';
import type { CropRect } from '#lib/photoCrop.js';

/** API used by the cropper snippet in PhotoFullscreen component tests. */
export const cropperHarness = {
	crop: { x: 0, y: 0, width: 0, height: 0 },
	viewportRect: { width: 0, height: 0 },
	zoom: 1,
	offset: { x: 0, y: 0 },
	setCrop: vi.fn((_crop: CropRect) => {}),
	setZoom: vi.fn((_zoom: number) => {})
};

/** Lay the frame out at a size, with a selection in it. */
export function layCropper(frame: { width: number; height: number }, crop: CropRect): void {
	cropperHarness.viewportRect = frame;
	cropperHarness.crop = crop;
}
