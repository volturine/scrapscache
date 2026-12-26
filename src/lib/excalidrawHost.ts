import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
	Excalidraw,
	exportToCanvas,
	hashElementsVersion,
	loadFromBlob
} from '@excalidraw/excalidraw';
// A `<link>` added when a canvas mounts, not a CSS import: SvelteKit attaches the
// stylesheets of every lazily imported module to the page that can load them, so an
// import here would block the first paint of every notes page on 140 KB of CSS.
import stylesheetUrl from '@excalidraw/excalidraw/index.css?url';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type {
	AppState,
	BinaryFiles,
	ExcalidrawImperativeAPI,
	LibraryItems
} from '@excalidraw/excalidraw/types';
import {
	CANVAS_ELEMENT_TYPES,
	type CanvasElement,
	type CanvasFile,
	type CanvasScene
} from './canvasAttachment';
import { stableStringify } from './model/stableStringify';
import { linkStylesheet } from './stylesheetLink';

const THUMBNAIL_WIDTH = 480;
const THUMBNAIL_HEIGHT = 360;

export interface ExcalidrawHost {
	destroy(): void;
	snapshot(): CanvasScene;
	thumbnail(): Promise<{ dataUrl: string; width: number; height: number }>;
	/** Show a library that changed outside this editor. */
	showLibrary(items: readonly unknown[]): void;
	/** Whether Escape still puts something down inside the drawing: a tool, a line, a menu. */
	wantsEscape(): boolean;
}

interface HostOptions {
	initialScene?: CanvasScene;
	dark: boolean;
	readOnly?: boolean;
	library: readonly unknown[];
	/** The library as this editor last showed it, and as the user has now left it. */
	onLibraryChange(previous: readonly unknown[], next: readonly unknown[]): void;
	/** The drawing itself changed: whether it now differs from the one that was opened. */
	onDrawingChange?(differs: boolean): void;
}

function canvasToDataUrl(canvas: HTMLCanvasElement): Promise<string> {
	return new Promise((resolve, reject) => {
		const read = (blob: Blob | null) => {
			if (!blob) {
				canvas.toBlob(readPng, 'image/png');
				return;
			}
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(reader.error ?? new Error('Could not read canvas preview.'));
			reader.readAsDataURL(blob);
		};
		const readPng = (blob: Blob | null) => {
			if (blob) {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result));
				reader.onerror = () => reject(reader.error ?? new Error('Could not read canvas preview.'));
				reader.readAsDataURL(blob);
				return;
			}
			reject(new Error('Could not create a canvas preview.'));
		};
		canvas.toBlob(read, 'image/webp', 0.82);
	});
}

/**
 * What of a drawing is kept. Excalidraw holds on to erased elements so it can bring them
 * back; saved, they would show in the preview and carry the photos the user took out.
 */
function keptElements<T extends { type: string; isDeleted?: unknown }>(
	elements: readonly T[]
): T[] {
	return elements.filter((element) => !element.isDeleted && CANVAS_ELEMENT_TYPES.has(element.type));
}

function sceneElements(elements: CanvasElement[] = []): readonly ExcalidrawElement[] {
	return keptElements(elements) as unknown as ExcalidrawElement[];
}

function sceneFiles(files?: Record<string, CanvasFile>): BinaryFiles {
	if (!files) return {};
	return files as unknown as BinaryFiles;
}

function snapshotFiles(
	elements: readonly ExcalidrawElement[],
	files: BinaryFiles
): Record<string, CanvasFile> {
	const referenced = new Set(
		elements
			.filter(
				(element) =>
					element.type === 'image' &&
					'fileId' in element &&
					typeof (element as { fileId?: unknown }).fileId === 'string'
			)
			.map((element) => String((element as { fileId: string }).fileId))
	);
	const next: Record<string, CanvasFile> = {};
	for (const [id, file] of Object.entries(files)) {
		if (!referenced.has(id)) continue;
		next[id] = {
			id: file.id,
			mimeType: file.mimeType,
			dataURL: file.dataURL,
			created: file.created
		};
	}
	return next;
}

function frameThumbnail(source: HTMLCanvasElement, background: string): HTMLCanvasElement {
	const thumbnail = document.createElement('canvas');
	thumbnail.width = THUMBNAIL_WIDTH;
	thumbnail.height = THUMBNAIL_HEIGHT;
	const context = thumbnail.getContext('2d');
	if (!context) throw new Error('Could not create a canvas preview.');
	context.fillStyle = /^#[0-9a-f]{6}$/i.test(background) ? background : '#ffffff';
	context.fillRect(0, 0, thumbnail.width, thumbnail.height);
	const scale = Math.min(thumbnail.width / source.width, thumbnail.height / source.height);
	const width = source.width * scale;
	const height = source.height * scale;
	context.drawImage(
		source,
		(thumbnail.width - width) / 2,
		(thumbnail.height - height) / 2,
		width,
		height
	);
	return thumbnail;
}

export async function renderCanvasThumbnail(
	scene: CanvasScene
): Promise<{ dataUrl: string; width: number; height: number }> {
	const elements = sceneElements(scene.elements);
	const files = sceneFiles(scene.files);
	const appState = (scene.appState ?? {}) as Partial<AppState>;
	if (elements.length === 0) throw new Error('Cannot create thumbnail for empty canvas.');
	const canvas = await exportToCanvas({
		elements,
		appState: {
			...appState,
			exportBackground: true,
			exportWithDarkMode: false
		},
		files,
		maxWidthOrHeight: 480,
		exportPadding: 20
	});
	const thumbnail = frameThumbnail(
		canvas,
		typeof appState.viewBackgroundColor === 'string' ? appState.viewBackgroundColor : '#ffffff'
	);
	return {
		dataUrl: await canvasToDataUrl(thumbnail),
		width: THUMBNAIL_WIDTH,
		height: THUMBNAIL_HEIGHT
	};
}

export async function restoreSceneFromBlob(blob: Blob): Promise<CanvasScene> {
	if (typeof loadFromBlob !== 'function') throw new Error('loadFromBlob is not available.');
	const restored = await loadFromBlob(blob, null, null);
	return {
		elements: keptElements(restored.elements ?? []) as unknown as CanvasElement[],
		appState: (restored.appState ?? {}) as Record<string, unknown>,
		files: sceneFiles(restored.files as unknown as Record<string, CanvasFile>) as unknown as Record<
			string,
			CanvasFile
		>
	};
}

export async function mountExcalidraw(
	node: HTMLElement,
	options: HostOptions
): Promise<ExcalidrawHost> {
	await linkStylesheet(stylesheetUrl);
	return new Promise((resolve) => {
		let root: Root | null = createRoot(node);
		let elements: readonly ExcalidrawElement[] = sceneElements(
			options.initialScene?.elements ?? []
		);
		let appState = (options.initialScene?.appState ?? {}) as Partial<AppState>;
		let files: BinaryFiles = sceneFiles(options.initialScene?.files);
		let api: ExcalidrawImperativeAPI | null = null;
		let shownLibrary: readonly unknown[] = options.library;
		// Scrolling, zooming and selecting are reported as changes too. This says what is
		// drawn, and `opened` what was drawn when Excalidraw had loaded the scene.
		const drawing = () => `${hashElementsVersion(elements)}:${appState.viewBackgroundColor}`;
		let opened: string | null = null;
		let shown: string | null = null;
		// Excalidraw reports every library it is given back through onLibraryChange,
		// normalized. That report is its copy of ours, not something the user did.
		let loadingLibrary = true;
		let libraryPushes = 0;

		const buildHost = (): ExcalidrawHost => ({
			destroy() {
				root?.unmount();
				root = null;
			},
			snapshot() {
				return {
					elements: elements as unknown as CanvasElement[],
					appState: appState as Record<string, unknown>,
					files: snapshotFiles(elements, files)
				};
			},
			async thumbnail() {
				if (elements.length === 0) throw new Error('Draw something before saving the canvas.');
				return renderCanvasThumbnail({
					elements: elements as unknown as CanvasElement[],
					appState: appState as Record<string, unknown>,
					files: snapshotFiles(elements, files)
				});
			},
			showLibrary(items) {
				if (!api || stableStringify(items) === stableStringify(shownLibrary)) return;
				shownLibrary = items;
				libraryPushes += 1;
				// Settles only after Excalidraw has reported the library it was given.
				void api
					.updateLibrary({ libraryItems: items as LibraryItems, merge: false })
					.catch(() => undefined)
					.finally(() => {
						libraryPushes -= 1;
					});
			},
			wantsEscape() {
				const state = api?.getAppState();
				if (!state) return false;
				if (
					state.contextMenu ||
					state.openMenu ||
					state.openPopup ||
					// A docked sidebar stays; Escape is not for it.
					(state.openSidebar && !state.defaultSidebarDockedPreference) ||
					state.openDialog ||
					// Its toolbar's own menus and pop-ups, and the questions it asks over the page.
					node.querySelector('.dropdown-menu, [data-radix-popper-content-wrapper]') ||
					document.querySelector('.excalidraw-modal-container [role="dialog"]')
				) {
					return true;
				}
				if (state.viewModeEnabled) return false;
				return (
					state.activeTool.type !== 'selection' ||
					!!(
						state.editingTextElement ||
						state.editingLinearElement ||
						state.croppingElementId ||
						state.newElement ||
						state.multiElement
					)
				);
			}
		});

		root.render(
			React.createElement(Excalidraw, {
				initialData: {
					elements: sceneElements(options.initialScene?.elements),
					// A canvas given no background of its own lets the editor surface show
					// through, so the screen stays one colour from the status bar to the
					// home indicator. Saved scenes keep the background they were given.
					appState: {
						viewBackgroundColor: 'transparent',
						...options.initialScene?.appState
					} as Partial<AppState>,
					files: sceneFiles(options.initialScene?.files),
					libraryItems: options.library as LibraryItems
				},
				excalidrawAPI: (instance) => {
					api = instance;
					resolve(buildHost());
				},
				onChange: (nextElements, nextAppState, nextFiles) => {
					elements = keptElements(nextElements);
					appState = nextAppState;
					files = nextFiles;
					const now = drawing();
					opened ??= now;
					shown ??= now;
					if (now === shown) return;
					shown = now;
					options.onDrawingChange?.(now !== opened);
				},
				onLibraryChange: (items) => {
					const previous = shownLibrary;
					shownLibrary = items;
					if (loadingLibrary || libraryPushes > 0) {
						loadingLibrary = false;
						return;
					}
					options.onLibraryChange(previous, items);
				},
				autoFocus: true,
				detectScroll: false,
				handleKeyboardGlobally: true,
				langCode: 'en',
				theme: options.dark ? 'dark' : 'light',
				viewModeEnabled: options.readOnly ?? false,
				validateEmbeddable: false,
				renderEmbeddable: () => null,
				onLinkOpen: (_element, event) => event.preventDefault(),
				UIOptions: {
					canvasActions: {
						changeViewBackgroundColor: true,
						clearCanvas: !options.readOnly,
						// In the iPhone app the save goes to the share sheet (#lib/native/browserFsAccess).
						export: { saveFileToDisk: true },
						loadScene: !options.readOnly,
						saveToActiveFile: true,
						toggleTheme: false,
						saveAsImage: false
					},
					tools: { image: !options.readOnly }
				}
			})
		);
	});
}
