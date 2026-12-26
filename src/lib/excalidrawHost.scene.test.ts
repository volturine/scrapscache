import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasElement } from './canvasAttachment';

type Props = {
	initialData: { elements: CanvasElement[]; appState: Record<string, unknown> };
	excalidrawAPI(api: unknown): void;
	onChange(elements: unknown[], appState: unknown, files: unknown): void;
};
const excalidraw = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('@excalidraw/excalidraw', () => ({
	Excalidraw: (props: Props) => {
		if (!excalidraw.props) queueMicrotask(() => props.excalidrawAPI({}));
		excalidraw.props = props;
		return null;
	},
	hashElementsVersion: (elements: { id: string; version: number }[]) =>
		elements.map(({ id, version }) => `${id}@${version}`).join(),
	exportToCanvas: vi.fn(),
	loadFromBlob: vi.fn()
}));
vi.mock('./stylesheetLink', () => ({ linkStylesheet: async () => undefined }));

import { mountExcalidraw, type ExcalidrawHost } from './excalidrawHost';

const shape = (id: string, over: Record<string, unknown> = {}): CanvasElement => ({
	id,
	type: 'rectangle',
	version: 1,
	x: 0,
	y: 0,
	width: 10,
	height: 10,
	...over
});
const view = (over: Record<string, unknown> = {}) => ({
	viewBackgroundColor: 'transparent',
	scrollX: 0,
	...over
});

describe('a mounted Excalidraw', () => {
	let host: ExcalidrawHost | undefined;
	afterEach(() => {
		host?.destroy();
		excalidraw.props = null;
	});

	async function mount(elements?: CanvasElement[], appState: Record<string, unknown> = {}) {
		const onDrawingChange = vi.fn();
		host = await mountExcalidraw(document.createElement('div'), {
			initialScene: elements && { elements, appState },
			dark: false,
			library: [],
			onLibraryChange: () => undefined,
			onDrawingChange
		});
		return { onDrawingChange, props: excalidraw.props as Props, host };
	}

	it('lets go of an erased photo and of its file', async () => {
		const { props, host } = await mount();
		const photo = shape('photo', { type: 'image', fileId: 'file' });
		const files = {
			file: { id: 'file', mimeType: 'image/png', dataURL: 'data:image/png;base64,AA==', created: 1 }
		};
		props.onChange([photo, shape('kept')], view(), files);
		expect(Object.keys(host.snapshot().files!)).toEqual(['file']);

		props.onChange([{ ...photo, isDeleted: true, version: 2 }, shape('kept')], view(), files);

		expect(host.snapshot().elements.map(({ id }) => id)).toEqual(['kept']);
		expect(host.snapshot().files).toEqual({});
	});

	it('has nothing to save once everything is erased', async () => {
		const { props, host } = await mount();
		props.onChange([shape('gone', { isDeleted: true })], view(), {});
		await expect(host.thumbnail()).rejects.toThrow('Draw something');
	});

	it('keeps frames', async () => {
		const { props, host } = await mount();
		props.onChange([shape('frame', { type: 'frame' })], view(), {});
		expect(host.snapshot().elements).toHaveLength(1);
	});

	it('opens a scene without a background on the surface of the editor, and keeps a chosen one', async () => {
		const plain = await mount([shape('a')]);
		expect(plain.props.initialData.appState.viewBackgroundColor).toBe('transparent');
		host?.destroy();
		excalidraw.props = null;
		const coloured = await mount([shape('a')], { viewBackgroundColor: '#ffc9c9' });
		expect(coloured.props.initialData.appState.viewBackgroundColor).toBe('#ffc9c9');
	});

	it('tells a changed drawing from one only scrolled', async () => {
		const { props, onDrawingChange } = await mount([shape('a')]);
		props.onChange([shape('a')], view(), {});
		props.onChange([shape('a')], view({ scrollX: 300, zoom: { value: 2 } }), {});
		expect(onDrawingChange).not.toHaveBeenCalled();

		props.onChange([shape('a', { version: 2 })], view(), {});
		expect(onDrawingChange).toHaveBeenLastCalledWith(true);
		props.onChange([shape('a')], view(), {});
		expect(onDrawingChange).toHaveBeenLastCalledWith(false);
		props.onChange([shape('a')], view({ viewBackgroundColor: '#ffc9c9' }), {});
		expect(onDrawingChange).toHaveBeenLastCalledWith(true);
	});
});
