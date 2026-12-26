import { describe, expect, it } from 'vitest';
import {
	cutPixels,
	isWholePhoto,
	regionFromView,
	regionInView,
	turnRegion,
	WHOLE_PHOTO
} from './photoCrop';

const view = (zoom = 1, x = 0, y = 0) => ({
	zoom,
	offset: { x, y },
	viewportRect: { width: 400, height: 200 }
});

describe('photo crop', () => {
	it('reads a selection as a share of the photo, zoomed and moved too', () => {
		const crop = { x: 100, y: 50, width: 200, height: 100 };
		expect(regionFromView(crop, view())).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
		// At twice the size the same selection covers half as much, and moving the
		// photo right by 100 puts what is 50 further left under it.
		expect(regionFromView(crop, view(2, 100))).toEqual({
			x: 0.25,
			y: 0.375,
			width: 0.25,
			height: 0.25
		});
	});

	it('takes the whole photo while the view has no size', () => {
		const unmeasured = { ...view(), viewportRect: { width: 0, height: 0 } };
		expect(regionFromView({ x: 0, y: 0, width: 0, height: 0 }, unmeasured)).toEqual(WHOLE_PHOTO);
	});

	it('puts a part of the photo back where it was read from', () => {
		const crop = { x: 100, y: 50, width: 200, height: 100 };
		expect(regionInView(regionFromView(crop, view()), view().viewportRect)).toEqual(crop);
	});

	it('comes round to the same part after four turns', () => {
		const region = { x: 0.125, y: 0.25, width: 0.5, height: 0.625 };
		// The top left corner goes to the top right.
		expect(turnRegion(region)).toEqual({ x: 0.125, y: 0.125, width: 0.625, height: 0.5 });
		expect(turnRegion(turnRegion(turnRegion(turnRegion(region))))).toEqual(region);
		expect(turnRegion(WHOLE_PHOTO)).toEqual(WHOLE_PHOTO);
	});

	it('knows the whole photo from a part of it', () => {
		expect(isWholePhoto(WHOLE_PHOTO)).toBe(true);
		expect(isWholePhoto({ x: 0, y: 0, width: 1, height: 0.99 })).toBe(false);
	});

	it('cuts whole pixels of the turned photo', () => {
		const size = { width: 1200, height: 600 };
		expect(cutPixels({ turns: 1, region: WHOLE_PHOTO }, size)).toEqual({
			x: 0,
			y: 0,
			width: 600,
			height: 1200
		});
		expect(cutPixels({ turns: 0, region: { x: 0.5, y: 0, width: 0.5, height: 1 } }, size)).toEqual({
			x: 600,
			y: 0,
			width: 600,
			height: 600
		});
	});
});
