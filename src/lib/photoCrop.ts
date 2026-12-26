// Where a crop stands on a photo. The cropper works in screen pixels of a view that
// is resized, zoomed and turned; a crop is kept as a share of the turned photo, so it
// means the same in every one of them and in the full-size picture it is cut from.

export type CropRect = { x: number; y: number; width: number; height: number };

/** Part of a photo: quarter turns clockwise first, then a cut in shares of the turned picture. */
export type PhotoCut = { turns: number; region: CropRect };

export const WHOLE_PHOTO: CropRect = { x: 0, y: 0, width: 1, height: 1 };

/** The cropper's view: what the zoomed and moved photo is seen through. */
export type CropView = {
	zoom: number;
	offset: { x: number; y: number };
	viewportRect: { width: number; height: number };
};

const share = (value: number) => Math.min(1, Math.max(0, value));

/** The part of the photo a selection in the view covers. A view not measured yet covers it all. */
export function regionFromView(crop: CropRect, view: CropView): CropRect {
	const { width, height } = view.viewportRect;
	if (!(width > 0 && height > 0 && crop.width > 0 && crop.height > 0)) return WHOLE_PHOTO;
	const left = share(((crop.x - view.offset.x) / width - 0.5) / view.zoom + 0.5);
	const top = share(((crop.y - view.offset.y) / height - 0.5) / view.zoom + 0.5);
	const right = share(((crop.x + crop.width - view.offset.x) / width - 0.5) / view.zoom + 0.5);
	const bottom = share(((crop.y + crop.height - view.offset.y) / height - 0.5) / view.zoom + 0.5);
	return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Where a part of the photo stands in a view that is neither zoomed nor moved. */
export function regionInView(region: CropRect, view: CropView['viewportRect']): CropRect {
	return {
		x: region.x * view.width,
		y: region.y * view.height,
		width: region.width * view.width,
		height: region.height * view.height
	};
}

/** The same part of the photo after one more quarter turn clockwise. */
export function turnRegion(region: CropRect): CropRect {
	return {
		x: share(1 - region.y - region.height),
		y: region.x,
		width: region.height,
		height: region.width
	};
}

/** Half a pixel of a large screen: the cropper rounds nothing, but the view is measured. */
const WHOLE_TOLERANCE = 0.0005;

export function isWholePhoto(region: CropRect): boolean {
	return (
		region.x <= WHOLE_TOLERANCE &&
		region.y <= WHOLE_TOLERANCE &&
		region.x + region.width >= 1 - WHOLE_TOLERANCE &&
		region.y + region.height >= 1 - WHOLE_TOLERANCE
	);
}

/** A photo's size after quarter turns. */
export function turnedSize(
	size: { width: number; height: number },
	turns: number
): { width: number; height: number } {
	return turns % 2 === 0
		? { width: size.width, height: size.height }
		: { width: size.height, height: size.width };
}

/** The cut in whole pixels of the turned full-size picture, never past its edges. */
export function cutPixels(cut: PhotoCut, size: { width: number; height: number }): CropRect {
	const turned = turnedSize(size, cut.turns);
	const x = Math.min(turned.width - 1, Math.round(cut.region.x * turned.width));
	const y = Math.min(turned.height - 1, Math.round(cut.region.y * turned.height));
	const right = Math.round((cut.region.x + cut.region.width) * turned.width);
	const bottom = Math.round((cut.region.y + cut.region.height) * turned.height);
	return {
		x,
		y,
		width: Math.max(1, Math.min(turned.width, right) - x),
		height: Math.max(1, Math.min(turned.height, bottom) - y)
	};
}
