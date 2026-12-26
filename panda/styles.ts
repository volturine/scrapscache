/** Central visual contracts. Keep component styling in Panda and compose these classes in Svelte. */
import { css, cva, cx } from 'styled-system/css';
import { center, flex, hstack, vstack } from 'styled-system/patterns';

const truncateText = {
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap'
} as const;
const square = <T extends string>(value: T) => ({ h: value, w: value });
const fullSize = square('full');
const flexFill = { minW: 0, flex: '1' } as const;
const flexPane = { minH: 0, flex: '1' } as const;
const column = { display: 'flex', flexDirection: 'column' } as const;
const iconSm = square('1rem');
const iconMd = square('1.25rem');
const iconXs = square('0.875rem');
const rowCenter = { display: 'flex', alignItems: 'center' } as const;
const rowGapSm = { ...rowCenter, gap: 'sm' } as const;
const rowGapMd = { ...rowCenter, gap: 'md' } as const;
const flexCenter = { display: 'flex', alignItems: 'center', justifyContent: 'center' } as const;
const gridCenter = { display: 'grid', placeItems: 'center' } as const;
const clickable = { cursor: 'pointer' } as const;
const interactive = { cursor: 'pointer', touchAction: 'manipulation' } as const;
// Horizontal strips inside vertical scrollers must opt back into sideways touch pans.
const sidewaysScroller = {
	overflowX: 'auto',
	overscrollBehaviorX: 'contain',
	touchAction: 'pan-x pan-y pinch-zoom'
} as const;
const mutedText = { color: 'scrapscache.textMuted' } as const;
const cardRadius = { rounded: 'card' } as const;
const controlRadius = { rounded: 'control' } as const;
const subtleHover = { _hoverable: { bg: 'scrapscache.interactiveHover' } } as const;
/** iPhone Duo's column controls: a blurred, faintly lit surface over the page. */
const glassSurface = {
	bg: 'scrapscache.columnGlass',
	borderWidth: 'hairline',
	borderColor: 'scrapscache.columnGlassBorder',
	backdropFilter: 'blur(14px)',
	boxShadow: '0 4px 16px rgba(0, 0, 0, 0.18)'
} as const;
const mediaHover = {
	_hoverable: { bg: 'scrapscache.mediaControlHover', color: 'scrapscache.mediaText' }
} as const;
const border = { borderWidth: 'hairline', borderColor: 'scrapscache.border' } as const;
const subtleBorder = {
	borderWidth: 'hairline',
	borderColor: 'scrapscache.borderSubtle'
} as const;
const colorTransition = {
	transition: 'background-color 120ms ease, border-color 120ms ease, color 120ms ease'
} as const;
const mediaInteractive = { ...colorTransition, ...mediaHover } as const;
const absoluteCenterY = {
	position: 'absolute',
	top: '50%',
	transform: 'translateY(-50%)'
} as const;
const fullscreenShell = { inset: 0, zIndex: 80, ...column } as const;
const flexTruncate = { ...flexFill, ...truncateText } as const;
const flexTruncateClass = css(flexTruncate);
/**
 * A menu of choices rendered into the overlay host: the search filters' and the selection
 * bar's. A label's name can be longer than a narrow frame is wide, so the menu stops at
 * the frame and the name is cut short.
 */
const choiceMenu = css({
	minW: '12rem',
	maxW: 'calc(var(--app-frame-width) - 1rem)',
	maxH: 'min(60vh, 24rem)',
	overflowY: 'auto',
	py: '2xs',
	'& [data-part="item-text"]': { minW: 0, ...truncateText }
});
/** Settings > Text and code sizes note titles on their own; the card recipe reads it too. */
const noteTitleSize = 'var(--title-font-size, token(fontSizes.title))';
/** An open note's title keeps its share over a card's (display over title, 20:15). */
const openNoteTitleSize = 'calc(var(--title-font-size, token(fontSizes.title)) * 4 / 3)';
/**
 * A note's title field where a note is written: as tall as its text wraps to, with none
 * of it scrolled out of view, and never squeezed by the column it heads.
 */
const growingTitleField = {
	display: 'block',
	flexShrink: 0,
	w: 'full',
	resize: 'none',
	overflow: 'hidden',
	wordBreak: 'break-word',
	fieldSizing: 'content'
} as const;
const kanbanColumnSize = {
	w: 'min(calc(var(--note-card-width) + 1.5rem), calc(var(--app-frame-width) - 2rem))',
	flexShrink: 0
} as const;
const filterPanel = {
	direction: 'column',
	gap: 'sm',
	...cardRadius,
	borderWidth: 'hairline',
	borderColor: 'scrapscache.borderSubtle',
	bg: 'scrapscache.surface',
	p: 'sm',
	fontSize: 'label'
} as const;
const workspaceContent = {
	...rowGapMd,
	...flexFill,
	textAlign: 'left'
} as const;
const iconSmClass = css(iconSm);
const iconMdClass = css(iconMd);

export const iconSizeSm = iconSmClass;
export const iconSizeMd = iconMdClass;
export const iconSizeXs = css(iconXs);

export const truncate = css(truncateText);

// Application layout primitives
/** Shared page and feed layout classes. These are layout primitives, not component recipes. */
export const viewPage = css({ pt: 'lg', pb: '3xl' });
/** A view's name for assistive technology where the page shows it another way. */
export const viewHeading = css({ srOnly: true });
/** A live region for assistive technology alone; the page never draws it. */
export const liveStatus = css({ srOnly: true });
/** Text for assistive technology only, such as a control's longer description. */
export const visuallyHidden = css({ srOnly: true });

/** The closed "Take a note…" bar's height in the top bar: compact on a phone, standard on tablet and desktop. */
const COMPOSER_BAR_HEIGHT_PHONE = '2.75rem';
const COMPOSER_BAR_HEIGHT = '3rem';
/** The frame the note bar and the search field share in the top row: one turns into the other in place. */
const TOP_ROW_FIELD = {
	h: { base: COMPOSER_BAR_HEIGHT_PHONE, md: COMPOSER_BAR_HEIGHT },
	rounded: 'card',
	borderWidth: 'hairline',
	borderColor: 'scrapscache.borderFaint',
	bg: 'scrapscache.bg'
} as const;
/** The closed bar's top edge in the row, where the open sheet starts: the bar is centred in the row. */
const COMPOSER_TOP_PHONE = `calc((var(--app-topbar-height) - ${COMPOSER_BAR_HEIGHT_PHONE}) / 2)`;
const COMPOSER_TOP = `calc((var(--app-topbar-height) - ${COMPOSER_BAR_HEIGHT}) / 2)`;

/**
 * Shared popover panel pieces reused across Settings, card actions, Text settings, and
 * search Filters so every control row, swatch row, switch and link keeps one look.
 */
const ACTION_MENU_BOX = {
	minW: '13rem',
	maxW: 'calc(var(--app-frame-width) - 1rem)',
	maxH: 'var(--available-height)',
	overflowY: 'auto',
	overscrollBehavior: 'contain',
	py: '2xs'
} as const;
const MENU_SEPARATOR = {
	borderTopWidth: 'hairline',
	borderColor: 'scrapscache.border',
	my: '2xs'
} as const;
const MENU_SECTION_LABEL = {
	px: 'md',
	pt: 'sm',
	pb: '2xs',
	textStyle: 'overline',
	...mutedText
} as const;
// Touch sizes follow the pointer, not the width: a phone in landscape and a tablet
// are coarse pointers wider than the sm breakpoint. A touch segment fills a 48 px
// row by itself, so the rows keep a gap or stacked segments butt into each other.
const MENU_CONTROL_ROW = {
	minH: { base: '2.5rem', _touch: '3rem' },
	gap: 'sm',
	px: 'md',
	py: '2xs'
} as const;
// Forced colours (Windows High Contrast) take fills and shadows away. A control whose fill
// is its state or its meaning keeps its own colours there; app.css outlines the rest.
const KEEP_COLORS = { forcedColorAdjust: 'none' } as const;
const MENU_SEGMENT = {
	gap: '3xs',
	p: '3xs',
	rounded: 'control',
	bg: 'scrapscache.surfaceSubtle',
	flexShrink: 0
} as const;
const MENU_LINK = {
	textStyle: 'label',
	color: 'scrapscache.accent',
	outline: 'none',
	rounded: 'compact',
	_hoverable: { textDecoration: 'underline' },
	'&[data-highlighted]': { textDecoration: 'underline' }
} as const;
const COLOR_SWATCH_GROUP = { px: 'md', pt: 'xs', pb: 'xs' } as const;
const SWITCH_CONTROL = {
	...KEEP_COLORS,
	display: 'inline-flex',
	alignItems: 'center',
	flexShrink: 0,
	w: '2.5rem',
	h: '1.5rem',
	p: '3xs',
	rounded: 'pill',
	bg: 'scrapscache.checklistBorder',
	transitionProperty: 'background-color',
	transitionDuration: '150ms',
	'&[data-state=checked], [data-state=checked] > &': { bg: 'scrapscache.accent' },
	// app.css takes outlines away, so keyboard focus is a ring drawn as a shadow.
	'&[data-focus-visible]': { boxShadow: '0 0 0 3px token(colors.scrapscache.focus)' }
} as const;
const SWITCH_THUMB = {
	...square('1.25rem'),
	rounded: 'pill',
	bg: 'scrapscache.knob',
	boxShadow: 'sm',
	transitionProperty: 'transform',
	transitionDuration: '150ms',
	'&[data-state=checked], [data-state=checked] > * > &': { transform: 'translateX(1rem)' },
	_motionReduce: { transition: 'none' }
} as const;

/**
 * The controls inside a menu: MenuChoiceRow (a name and its choices) and MenuColorSwatches.
 * Every menu that has one renders the component, so a fix to a control reaches them all.
 */
export const menuControlStyles = {
	/**
	 * A row whose choices do not fit beside its name (folded iPhone Duo, large text) puts
	 * them on a line of their own, across the panel. On a shared line the name takes the
	 * free space (its grow factor dwarfs the choices'), so the choices keep their own width.
	 */
	row: hstack({ ...MENU_CONTROL_ROW, flexWrap: 'wrap' }),
	label: css({ flex: '999 0 auto', textStyle: 'body' }),
	segment: hstack({ ...MENU_SEGMENT, flex: '1 0 auto', flexWrap: 'wrap', maxW: 'full' }),
	segmentItem: css({
		flex: '1 0 auto',
		...clickable,
		rounded: 'compact',
		...gridCenter,
		px: 'sm',
		py: '2xs',
		minW: { base: 'auto', _touch: '4rem' },
		// 44 px targets for touch; a fine pointer hits what it sees.
		minH: { base: 'auto', _touch: '2.75rem' },
		textAlign: 'center',
		textStyle: 'label',
		...mutedText,
		outline: 'none',
		transitionProperty: 'background-color, color, box-shadow',
		transitionDuration: '120ms',
		transitionTimingFunction: 'ease',
		_hoverable: { color: 'scrapscache.text', bg: 'scrapscache.interactiveHover' },
		_active: { bg: 'scrapscache.interactiveActive' },
		'&[data-state=checked]': {
			...KEEP_COLORS,
			bg: 'scrapscache.surface',
			color: 'scrapscache.text',
			fontWeight: 'strong',
			boxShadow: 'sm'
		},
		// A menu marks the segment the pointer or the arrow keys are on as it marks a row:
		// with a fill, a stronger one on the chosen segment, which has a fill already.
		'&[data-highlighted]': { color: 'scrapscache.text', bg: 'scrapscache.interactiveHover' },
		'&[data-highlighted][data-state=checked]': {
			bg: 'scrapscache.interactiveActive',
			_highContrast: { bg: 'scrapscache.surface' }
		},
		// Keyboard focus is a ring drawn as an outline, so it shows on the chosen
		// segment as well, whose shadow is its own. A radio's focus is always on the
		// chosen one.
		'&[data-focus-visible]': {
			color: 'scrapscache.text',
			outline: '2px solid token(colors.scrapscache.focus)',
			outlineOffset: '-2px'
		},
		// Settings > App icon greys out the notes while the icon is Automatic.
		'&[data-disabled]': { opacity: 0.45, cursor: 'default', pointerEvents: 'none' }
	}),
	/**
	 * Below md the twelve colours stand as two even rows of six across the menu, not eleven
	 * and one. The width is that of all twelve in a row, so the menu is as wide either way.
	 */
	swatches: css({
		display: { base: 'grid', md: 'flex' },
		gridTemplateColumns: 'repeat(6, 1.5rem)',
		justifyContent: { base: 'space-between', md: 'flex-start' },
		gap: 'xs',
		w: 'calc(12 * 1.5rem + 11 * token(spacing.xs))',
		maxW: 'full'
	}),
	swatch: css({
		...KEEP_COLORS,
		...gridCenter,
		w: '1.5rem',
		h: '1.5rem',
		rounded: 'full',
		borderWidth: 'strong',
		borderColor: 'scrapscache.borderSubtle',
		cursor: 'pointer',
		outline: 'none',
		'&[data-state=checked]': { borderColor: 'scrapscache.accent' },
		'&[data-highlighted]': { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' }
	}),
	swatchCheck: css({ ...gridCenter, color: 'scrapscache.text' })
};

export const appLayout = {
	shell: css({
		h: 'full',
		w: 'full',
		overflow: 'hidden',
		bg: 'scrapscache.bg',
		color: 'scrapscache.text'
	}),
	// The phone tab bar ends where the app frame does: above the home indicator, and
	// short of a status bar down the side (iPhone Duo folded). This carries its surface
	// and top rule across the whole bottom band so the bar reads as edge to edge, with
	// the system's indicators drawn over it. It sits before the frame in the document
	// and at the same level, so the frame paints over it; a negative z-index would put
	// it under the body's own background instead.
	tabBarSafeArea: css({
		position: 'fixed',
		left: 0,
		right: 0,
		bottom: 0,
		h: 'calc(var(--app-inset-bottom) + var(--app-tabbar-height))',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		zIndex: 0,
		pointerEvents: 'none'
	}),
	// No edge of its own: its surface is what sets it apart.
	sidebar: css({
		w: '16rem',
		flexShrink: 0,
		bg: 'scrapscache.surface'
	}),
	column: css({ ...column, minH: 0, minW: 0, flex: '1' }),
	canvas: css({ position: 'relative', minH: 0, minW: 0, flex: '1' }),
	feed: css({
		h: 'full',
		minH: 0,
		overflowY: 'auto',
		overflowX: 'hidden',
		// The feed's own layers stay inside it, so nothing in it can paint over the
		// top bar's open composer, menus or the note editor above.
		isolation: 'isolate',
		px: 'lg',
		// An overlaid software keyboard (.app-float ends at --app-keyboard-bottom) must not
		// cover the last card, so the room under the feed grows with it. The Labels
		// screen fills the feed with Archive and Trash at its foot; that room would push
		// them up over the keys, so it keeps the resting padding and sits still.
		pb: 'calc(var(--app-keyboard-bottom) + token(spacing.3xl))',
		'&:has([data-labels-screen])': { pb: '3xl' },
		// Reminders on an open iPhone Duo or a small tablet size their calendar by the
		// feed. Only then is the feed a size container: that also makes it the
		// containing block of anything fixed inside it.
		'&:has(> :not([hidden]) > [data-reminders-view])': { mdToLg: { containerType: 'size' } }
	})
};

const publicHeaderBase = {
	position: 'sticky',
	top: 0,
	zIndex: 20,
	borderBottomWidth: 'hairline',
	borderColor: 'scrapscache.border',
	bg: 'scrapscache.surface',
	backdropFilter: 'blur(4px)'
} as const;

const publicBadgeBase = {
	...rowCenter,
	gap: 'sm',
	...cardRadius,
	borderWidth: 'hairline',
	px: 'md',
	py: '2xs',
	fontSize: 'label',
	fontWeight: 'interactive'
} as const;

/** Shared contracts for the standalone legal, error, and support pages. */
export const publicPageStyles = {
	root: css({ minH: '100dvh', bg: 'scrapscache.bg', color: 'scrapscache.text' }),
	header: css(publicHeaderBase),
	headerInner: hstack({
		mx: 'auto',
		w: 'full',
		maxW: '4xl',
		justifyContent: 'space-between',
		px: { base: 'lg', sm: 'xl' },
		py: 'sm'
	}),
	backLink: hstack({
		gap: 'sm',
		fontSize: 'body',
		fontWeight: 'interactive',
		...mutedText,
		...clickable,
		transition: 'color 120ms ease',
		_hoverable: { color: 'scrapscache.text' }
	}),
	iconSm: iconSmClass,
	mutedIcon: css({ ...iconSm, ...mutedText }),
	iconXs: css(iconXs),
	brand: css({ textStyle: 'overline', ...mutedText }),
	wideMain: css({
		mx: 'auto',
		w: 'full',
		maxW: '4xl',
		px: { base: 'lg', sm: 'xl' },
		py: { base: '4xl', sm: '6xl' }
	}),
	narrowMain: css({
		mx: 'auto',
		w: 'full',
		maxW: '2xl',
		px: { base: 'lg', sm: 'xl' },
		py: { base: 'page', sm: 'pageWide' },
		textAlign: 'center'
	}),
	intro: vstack({ gap: 'sm' }),
	privacyBadge: css({
		...publicBadgeBase,
		borderColor: 'scrapscache.success/20',
		bg: 'scrapscache.successSubtle',
		color: 'scrapscache.success'
	}),
	termsBadge: css({
		...publicBadgeBase,
		borderColor: 'scrapscache.accent/20',
		bg: 'scrapscache.accentSubtle',
		color: 'scrapscache.accent'
	}),
	badgeIcon: css({ ...iconXs, flexShrink: 0 }),
	warningIcon: css({ color: 'scrapscache.warning' }),
	pageTitle: css({
		mt: '2xs',
		fontSize: { base: 'pageTitle', sm: 'pageTitleWide' },
		fontWeight: 'strong',
		letterSpacing: 'tight'
	}),
	updated: css({ fontSize: 'body', ...mutedText }),
	sections: css({
		mt: '3xl',
		display: 'grid',
		gap: '3xl',
		fontSize: { base: 'body', sm: 'subtitle' },
		lineHeight: 'relaxed'
	}),
	section: css({
		...cardRadius,
		...border,
		bg: 'scrapscache.surface',
		p: { base: '2xl', sm: '3xl' }
	}),
	sectionHeading: hstack({
		gap: 'sm',
		fontSize: 'pageSection',
		fontWeight: 'heading',
		color: 'scrapscache.text'
	}),
	sectionIcon: css({ ...iconMd, flexShrink: 0, color: 'scrapscache.accent' }),
	sectionCopy: css({ mt: 'md', ...mutedText }),
	sectionList: css({
		mt: 'sm',
		display: 'grid',
		gap: '2xs',
		listStyleType: 'disc',
		listStylePosition: 'inside',
		...mutedText
	}),
	footer: flex({
		mt: 'page',
		flexWrap: 'wrap',
		align: 'center',
		justify: 'space-between',
		gap: 'lg',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		pt: 'xl',
		fontSize: 'label',
		...mutedText
	}),
	footerLinks: hstack({ gap: '3xl' }),
	footerLink: css({
		textDecoration: 'underline',
		_hoverable: { color: 'scrapscache.text' }
	}),
	inlineLink: css({
		color: 'scrapscache.accent',
		textDecoration: 'underline',
		textUnderlineOffset: '2px',
		transition: 'color 120ms ease',
		_hoverable: { color: 'scrapscache.text' }
	}),
	errorRoot: flex({
		minH: '100dvh',
		direction: 'column',
		align: 'center',
		justify: 'center',
		px: 'lg',
		py: '4xl',
		textAlign: 'center'
	}),
	errorContent: flex({ maxW: 'md', direction: 'column', align: 'center' }),
	errorIcon: css({
		...gridCenter,
		...square('4rem'),
		mb: 'lg',
		...cardRadius,
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		...mutedText,
		boxShadow: 'sm'
	}),
	errorGlyph: css({ ...square('2rem') }),
	errorActionGlyph: css({ ...square('1rem') }),
	errorCode: css({ textStyle: 'overline' }),
	errorTitle: css({
		mt: '2xs',
		fontSize: { base: 'heading', sm: 'pageSection' },
		fontWeight: 'strong',
		letterSpacing: 'tight'
	}),
	errorMessage: css({ mt: 'sm', fontSize: 'body', lineHeight: 'relaxed', ...mutedText }),
	errorAction: css({ mt: '3xl', gap: 'sm', px: 'xl' }),
	thankYouMark: css({
		...gridCenter,
		...square('4rem'),
		mx: 'auto',
		...cardRadius,
		borderWidth: 'hairline',
		borderColor: 'scrapscache.danger/20',
		bg: 'scrapscache.dangerSubtle',
		color: 'scrapscache.danger'
	}),
	thankYouMarkGlyph: css({ ...square('2rem'), fill: 'currentColor', opacity: 0.2 }),
	thankYouTitle: css({
		mt: 'xl',
		fontSize: { base: 'pageTitle', sm: 'pageTitleWide' },
		fontWeight: 'strong',
		letterSpacing: 'tight'
	}),
	thankYouLead: css({ mt: 'lg', fontSize: 'subtitle', lineHeight: 'relaxed', ...mutedText }),
	supportCard: css({
		mt: '4xl',
		...cardRadius,
		...border,
		bg: 'scrapscache.surface',
		p: { base: '2xl', sm: '3xl' },
		textAlign: 'left'
	}),
	supportTitle: css({ fontSize: 'heading', fontWeight: 'heading' }),
	supportList: css({
		mt: 'xl',
		display: 'grid',
		gap: 'lg',
		fontSize: 'body',
		...mutedText
	}),
	supportItem: hstack({ alignItems: 'flex-start', gap: 'sm' }),
	supportIcon: css({ mt: '3xs', ...iconSm, flexShrink: 0 }),
	supportStar: css({ color: 'scrapscache.warning' }),
	supportShield: css({ color: 'scrapscache.success' }),
	supportHeart: css({ color: 'scrapscache.danger' }),
	supportStrong: css({ fontWeight: 'interactive', color: 'scrapscache.text' }),
	supportActions: css({
		mt: 'xl',
		display: 'flex',
		flexWrap: 'wrap',
		alignItems: 'center',
		gap: 'sm',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		pt: 'xl'
	}),
	supportExternalIcon: css({ opacity: 0.7 }),
	thankYouFooter: css({ mt: 'page', fontSize: 'label', ...mutedText })
};

/** Operator dashboard layout contracts; controls still use the shared recipes. */
export const adminPageStyles = {
	root: css({ minH: '100dvh', p: { base: 'lg', sm: '3xl' } }),
	content: vstack({ mx: 'auto', w: 'full', maxW: '5xl', gap: '3xl', alignItems: 'stretch' }),
	header: hstack({ alignItems: 'baseline', justifyContent: 'space-between', gap: 'lg' }),
	headerActions: hstack({ gap: 'md', fontSize: 'body' }),
	title: css({ fontSize: 'pageSection', fontWeight: 'heading' }),
	loading: css({ ...mutedText }),
	error: css({ fontSize: 'body', color: 'scrapscache.danger' }),
	saved: css({ fontSize: 'body', color: 'scrapscache.success', fontWeight: 'interactive' }),
	skeletonCard: css({ gap: 'sm' }),
	skeletonBar: css({
		display: 'block',
		h: '0.875rem',
		w: '40%',
		rounded: 'row',
		bg: 'scrapscache.interactiveActive',
		animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite'
	}),
	skeletonRow: css({ opacity: 0.6 }),
	signIn: vstack({ maxW: 'sm', gap: 'sm', alignItems: 'stretch' }),
	field: vstack({ gap: '2xs', fontSize: 'body', alignItems: 'stretch' }),
	fieldLabel: css({ display: 'block', ...mutedText }),
	fieldInput: css({ w: 'full' }),
	statGrid: css({
		display: 'grid',
		gap: 'sm',
		gridTemplateColumns: {
			base: 'minmax(0, 1fr)',
			sm: 'repeat(2, minmax(0, 1fr))',
			lg: 'repeat(4, minmax(0, 1fr))'
		}
	}),
	statCard: css({ ...cardRadius, ...border, p: 'md' }),
	statLabel: css({ fontSize: 'body', ...mutedText }),
	statValue: css({ fontSize: 'heading', fontWeight: 'heading' }),
	statCaption: css({ fontSize: 'caption', ...mutedText }),
	section: css({ display: 'grid', gap: 'sm', ...cardRadius, ...border, p: 'lg' }),
	sectionTitle: css({ fontSize: 'heading', fontWeight: 'heading' }),
	sectionDescription: css({ fontSize: 'body', ...mutedText }),
	settingsForm: css({
		display: 'grid',
		gap: 'sm',
		gridTemplateColumns: {
			base: 'minmax(0, 1fr)',
			sm: 'repeat(2, minmax(0, 1fr))',
			lg: 'repeat(3, minmax(0, 1fr))'
		}
	}),
	settingsSubmit: css({
		display: 'flex',
		alignItems: 'flex-end',
		gridColumn: { base: 'auto', sm: 'span 2', lg: 'span 3' }
	}),
	accounts: css({ display: 'grid', gap: 'sm' }),
	accountControls: hstack({ flexWrap: 'wrap', gap: 'sm' }),
	tableWrap: css({ overflowX: 'auto', ...cardRadius, ...border }),
	table: css({ w: 'full', borderCollapse: 'collapse', textAlign: 'left', fontSize: 'body' }),
	tableHead: css({ ...mutedText }),
	tableHeading: css({ p: 'sm', fontWeight: 'interactive' }),
	tableRow: css({
		cursor: 'pointer',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		_hoverable: { bg: 'scrapscache.interactiveHover' }
	}),
	tableCell: css({ p: 'sm' }),
	accountId: css({ fontFamily: 'mono', fontSize: 'label', wordBreak: 'break-all' }),
	accountOpen: css({
		textAlign: 'left',
		rounded: 'row',
		...clickable,
		outline: 'none'
	}),
	emptyCell: css({ p: 'md', ...mutedText }),
	pagination: hstack({ gap: 'sm', fontSize: 'body' }),
	selected: css({ display: 'grid', gap: 'sm', ...cardRadius, ...border, p: 'lg' }),
	selectedHeader: hstack({ alignItems: 'baseline', justifyContent: 'space-between', gap: 'md' }),
	selectedId: css({ fontFamily: 'mono', fontSize: 'body', wordBreak: 'break-all' }),
	selectedForm: css({ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 'md' }),
	selectedHint: css({ fontSize: 'caption', ...mutedText })
};

export const importGuideStyles = {
	source: css({
		p: 'md',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		rounded: 'card',
		bg: 'scrapscache.bg'
	}),
	sourceTitle: hstack({ gap: 'sm', fontWeight: 'interactive' }),
	sourceIcon: css({
		...gridCenter,
		w: '1.75rem',
		h: '1.75rem',
		rounded: 'control',
		bg: 'scrapscache.accentSubtle',
		color: 'scrapscache.accent'
	}),
	steps: css({
		display: 'grid',
		gap: 'sm',
		mt: 'md',
		p: 0,
		listStyle: 'none',
		counterReset: 'step'
	}),
	step: css({
		display: 'flex',
		alignItems: 'center',
		gap: 'sm',
		fontSize: 'compact',
		counterIncrement: 'step',
		'&::before': {
			content: 'counter(step)',
			...gridCenter,
			w: '1.25rem',
			h: '1.25rem',
			flexShrink: 0,
			rounded: 'pill',
			bg: 'scrapscache.interactiveHover',
			color: 'scrapscache.textMuted',
			fontSize: 'label',
			fontWeight: 'heading'
		}
	}),
	note: css({ mt: 'md', color: 'scrapscache.textMuted', textStyle: 'caption', lineHeight: 'body' }),
	noteStrong: css({ color: 'scrapscache.text', fontWeight: 'interactive' })
};

const mcpChoiceRow = {
	display: 'flex',
	alignItems: 'flex-start',
	gap: 'sm',
	...controlRadius,
	...border,
	p: 'md'
} as const;
const mcpSection = { ...column, px: 'xl', py: 'xl' } as const;

export const mcpAuthorizeStyles = {
	shell: css({
		position: 'fixed',
		inset: 0,
		zIndex: 100,
		...flexCenter,
		overflowY: 'auto',
		bg: 'scrapscache.bg',
		color: 'scrapscache.text',
		px: 'lg',
		py: '3xl'
	}),
	frame: css({ w: 'full', maxW: '28rem' }),
	back: css({
		display: 'inline-flex',
		alignItems: 'center',
		gap: 'sm',
		mb: 'lg',
		textStyle: 'bodyMuted',
		...colorTransition,
		_hoverable: { color: 'scrapscache.text' }
	}),
	card: css({
		overflow: 'hidden',
		rounded: 'dialog',
		...border,
		bg: 'scrapscache.surface',
		boxShadow: 'popover'
	}),
	header: css({ ...mcpSection, borderBottomWidth: 'hairline', borderColor: 'scrapscache.border' }),
	shield: css({
		...gridCenter,
		...square('2.75rem'),
		mb: 'md',
		...controlRadius,
		bg: 'scrapscache.accent',
		color: 'scrapscache.accentForeground'
	}),
	eyebrow: css({ mb: '2xs', textStyle: 'overline', color: 'scrapscache.accent' }),
	title: css({ textStyle: 'display' }),
	body: css({ ...mcpSection, gap: 'lg' }),
	origin: css({ ...controlRadius, ...border, bg: 'scrapscache.surfaceSubtle', p: 'md' }),
	originLabel: css({ ...rowCenter, gap: 'xs', mb: '2xs', textStyle: 'captionStrong' }),
	originUrl: css({ ...truncateText, fontFamily: 'mono', textStyle: 'caption' }),
	copy: css({
		...column,
		gap: 'sm',
		textStyle: 'bodyMuted',
		'& strong': { color: 'scrapscache.text', fontWeight: 'heading' }
	}),
	fine: css({ textStyle: 'caption' }),
	notice: cva({
		base: { ...mcpChoiceRow, textStyle: 'body', color: 'scrapscache.text' },
		variants: {
			tone: {
				danger: { borderColor: 'scrapscache.danger', bg: 'scrapscache.dangerSubtle' },
				warning: { borderColor: 'scrapscache.warning', bg: 'scrapscache.warningSubtle' }
			}
		}
	}),
	noticeIcon: css({ ...iconSm, flexShrink: 0, mt: '3xs' }),
	workspaces: css({ ...column, gap: 'sm', m: 0, minW: 0, p: 0, border: 'none' }),
	legend: css({ textStyle: 'overline' }),
	workspaceList: css({
		...column,
		gap: 'sm',
		maxH: 'min(16rem, 45dvh)',
		overflowY: 'auto',
		overscrollBehavior: 'contain',
		...controlRadius,
		...border,
		p: 'sm'
	}),
	option: css({
		...mcpChoiceRow,
		bg: 'scrapscache.bg',
		...clickable,
		transition: 'background-color 120ms ease, border-color 120ms ease',
		...subtleHover,
		'&:has(input:checked)': { borderColor: 'scrapscache.accent', bg: 'scrapscache.accentSubtle' }
	}),
	unavailableOption: css({ ...mcpChoiceRow, opacity: 0.72 }),
	radio: css({ mt: '3xs', accentColor: 'scrapscache.accent' }),
	optionText: css({ ...column, gap: '3xs', minW: 0 }),
	optionName: css({ textStyle: 'bodyStrong' }),
	optionCaption: css({ textStyle: 'caption' }),
	actions: css({ display: 'flex', gap: 'md' }),
	action: css({ flex: '1' })
};

// The iPhone app's first question: which server it syncs with (ServerPrompt).
export const serverPromptStyles = {
	choices: css({ ...column, gap: 'sm' }),
	option: css({
		...mcpChoiceRow,
		bg: 'scrapscache.bg',
		...clickable,
		transition: 'background-color 120ms ease, border-color 120ms ease',
		...subtleHover,
		'&:has(input:checked)': { borderColor: 'scrapscache.accent', bg: 'scrapscache.accentSubtle' }
	}),
	radio: css({ mt: '3xs', accentColor: 'scrapscache.accent' }),
	optionText: css({ ...column, gap: '3xs', minW: 0, flex: '1' }),
	optionName: css({ textStyle: 'bodyStrong' }),
	optionCaption: css({ textStyle: 'caption', color: 'scrapscache.textMuted' }),
	field: css({ mt: 'sm', w: 'full' }),
	status: css({ textStyle: 'caption', mt: 'xs' }),
	statusOk: css({ color: 'scrapscache.success' }),
	statusWarn: css({ color: 'scrapscache.warning' }),
	statusBad: css({ color: 'scrapscache.danger' }),
	actions: css({ display: 'flex', alignItems: 'center', gap: 'sm', mt: 'lg' }),
	later: css({
		mr: 'auto',
		textStyle: 'body',
		color: 'scrapscache.textMuted',
		...clickable,
		px: 'xs',
		py: '2xs',
		rounded: 'pill',
		'&:focus-visible': { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)', outline: 'none' }
	})
};

export const pwaStyles = {
	iosPortal: css({
		position: 'fixed',
		inset: 0,
		zIndex: 70,
		display: 'flex',
		alignItems: { base: 'flex-end', sm: 'center' },
		justifyContent: 'center',
		bg: 'scrapscache.backdrop',
		p: 'lg',
		backdropFilter: 'blur(4px)'
	}),
	iosPanel: css({
		w: 'full',
		maxW: '24rem',
		rounded: 'dialog',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		p: 'xl',
		color: 'scrapscache.text',
		boxShadow: 'dialog'
	}),
	iosHeader: css({
		...rowCenter,
		justifyContent: 'space-between',
		borderBottomWidth: 'hairline',
		borderColor: 'scrapscache.border',
		pb: 'md'
	}),
	iosTitle: hstack({ gap: 'sm', fontSize: 'compact', fontWeight: 'heading' }),
	iosClose: css({
		...gridCenter,
		rounded: 'control',
		p: 'xs',
		...mutedText,
		...clickable,
		_hoverable: { bg: 'scrapscache.interactiveHover' }
	}),
	iosSteps: vstack({
		gap: 'md',
		mt: 'xl',
		alignItems: 'stretch',
		fontSize: 'label',
		lineHeight: 'relaxed',
		color: 'scrapscache.textMuted'
	}),
	iosStep: hstack({ alignItems: 'flex-start', gap: 'sm' }),
	iosStepNumber: css({
		...gridCenter,
		w: '1.25rem',
		h: '1.25rem',
		flexShrink: 0,
		rounded: 'pill',
		bg: 'scrapscache.accentSubtle',
		color: 'scrapscache.accent',
		fontWeight: 'strong'
	}),
	iosAction: css({ color: 'scrapscache.text', fontWeight: 'interactive' }),
	iosDoneLayout: css({ mt: 'xl', w: 'full' })
};

const notesShellBase = css({
	w: 'full',
	mx: 'auto'
});
const notesListShell = css({ maxW: '45rem' });

export function notesShell(layout: 'grid' | 'list' = 'grid'): string {
	return layout === 'list' ? `${notesShellBase} ${notesListShell}` : notesShellBase;
}

export const popover = css({
	...border,
	bg: 'scrapscache.surface',
	...cardRadius,
	boxShadow: 'popover',
	animation: 'swapIn 140ms cubic-bezier(0.16, 1, 0.3, 1)'
});

/**
 * A picker opened over the app from a card, the selection bar or the composer: labels,
 * a reminder, a colour. It is rendered into the overlay host, whose box is the app
 * frame; the layer and the positioner take that box, so the picker is centred in the
 * frame and stays clear of the status bar, the keyboard and iPhone Duo's column. The
 * backdrop alone is fixed: it dims the whole screen, the column with it.
 *
 * The reminder picker is taller than a short phone, and than any phone's frame once
 * the keyboard is up. The positioner then scrolls from the picker's top, where its
 * field is: auto margins centre the picker only while it fits, where `align-items:
 * center` would cut it at both ends.
 */
export const pickerDialogStyles = {
	layer: css({ position: 'absolute', inset: 0, zIndex: 70 }),
	backdrop: css({
		position: 'fixed',
		inset: 0,
		bg: 'scrapscache.backdropSoft',
		backdropFilter: 'blur(2px)'
	}),
	positioner: css({
		position: 'absolute',
		inset: 0,
		display: 'flex',
		justifyContent: 'center',
		overflowY: 'auto',
		overscrollBehavior: 'contain',
		p: 'lg',
		'& > *': { my: 'auto' }
	})
};

export const tooltip = css({
	pointerEvents: 'none',
	zIndex: 120,
	rounded: 'control',
	bg: 'scrapscache.tooltipBg',
	color: 'scrapscache.tooltipText',
	px: 'sm',
	py: '2xs',
	textStyle: 'captionStrong',
	boxShadow: 'md',
	backdropFilter: 'blur(4px)',
	transition: 'opacity 150ms ease'
});

/** The filter buttons in the search field, their menus, and the mark on matched text. */
export const searchStyles = {
	triggers: hstack({ gap: '3xs', flexShrink: 0 }),
	trigger: css({
		flexShrink: 0,
		'&[data-set]': {
			color: 'scrapscache.accent',
			_hoverable: { color: 'scrapscache.accent' }
		}
	}),
	menu: choiceMenu,
	panel: css(ACTION_MENU_BOX),
	item: css({
		gap: 'sm',
		'&[data-highlighted]': {
			bg: 'scrapscache.interactiveHover'
		}
	}),
	heading: css({
		display: 'flex',
		alignItems: 'baseline',
		justifyContent: 'space-between',
		pr: 'md'
	}),
	sectionLabel: css(MENU_SECTION_LABEL),
	clear: css({ ...MENU_LINK, ...clickable }),
	colorGroup: css({ ...COLOR_SWATCH_GROUP, pt: '3xs' }),
	switchRow: hstack({
		...MENU_CONTROL_ROW,
		w: 'full',
		textAlign: 'left',
		...clickable,
		outline: 'none',
		transitionProperty: 'background-color',
		transitionDuration: '120ms',
		transitionTimingFunction: 'ease',
		_hoverable: { bg: 'scrapscache.interactiveHover' },
		// Where the arrow keys are, as on any menu row; the switch keeps its ring for a real switch.
		'&[data-highlighted]': { bg: 'scrapscache.interactiveHover' },
		_active: { bg: 'scrapscache.interactiveActive' }
	}),
	switchControl: css(SWITCH_CONTROL),
	switchThumb: css(SWITCH_THUMB),
	/** Why a card matched: the query's text, in the find bar's match colour. */
	mark: css({ bg: 'scrapscache.warningSubtle', color: 'inherit', rounded: 'compact' })
};

export const sectionHeaderStyles = {
	row: hstack({ mb: 'md', gap: 'md', px: 'sm' }),
	label: css({ textStyle: 'overline' }),
	count: css({ textStyle: 'caption', ...mutedText }),
	spacer: css({ flex: '1' })
};

const progressTrack = {
	h: '0.375rem',
	overflow: 'hidden',
	rounded: 'pill',
	bg: 'scrapscache.interactiveActive'
} as const;
const progressBar = {
	h: 'full',
	bg: 'scrapscache.accent',
	transition: 'width 150ms ease'
} as const;

export const progressMeter = {
	track: css(progressTrack),
	bar: css(progressBar),
	compact: {
		track: css({ ...progressTrack, h: '0.25rem' }),
		bar: css({ ...progressBar, transition: 'width 1000ms linear' })
	}
};

// Attachment preview contracts. Modes are fixed by their host component, so a
// class map avoids creating a runtime SVA for values that never change.
const canvasPreviewBase = {
	wrap: { position: 'relative', w: '9rem', flexShrink: 0 },
	btn: {
		position: 'relative',
		display: 'block',
		aspectRatio: '4/3',
		w: 'full',
		overflow: 'hidden',
		...cardRadius,
		...subtleBorder,
		bg: 'scrapscache.bg'
	},
	img: fullSize,
	loading: { ...gridCenter, ...fullSize, ...mutedText },
	caption: {
		position: 'absolute',
		insetX: 0,
		bottom: 0,
		bgGradient: 'to-t',
		gradientFrom: 'black/65',
		gradientTo: 'transparent',
		px: 'sm',
		pb: 'xs',
		pt: 'xl',
		textAlign: 'left',
		color: 'scrapscache.mediaText'
	},
	delBtn: {
		position: 'absolute',
		right: '2xs',
		top: '2xs',
		rounded: 'pill',
		bg: 'scrapscache.mediaSurfaceMuted',
		px: 'xs',
		py: '3xs',
		fontSize: 'label',
		color: 'scrapscache.mediaText',
		...interactive,
		...mediaHover,
		_active: { transform: 'scale(0.92)' }
	}
} as const;
const canvasPreviewEditor = {
	strip: { ...rowCenter, ...sidewaysScroller, maxH: '11rem', gap: 'sm', px: 'md', pb: 'sm' },
	btn: { ...interactive },
	img: { objectFit: 'contain' },
	loading: { fontSize: 'label' },
	caption: { fontSize: 'caption', fontWeight: 'interactive' }
} as const;
const canvasPreviewDisplay = {
	strip: { mt: 'sm', display: 'grid', gap: 'xs' },
	img: { objectFit: 'cover' },
	loading: { fontSize: 'caption' },
	caption: { fontSize: 'micro', fontWeight: 'heading' }
} as const;
export const canvasPreview = {
	editor: {
		strip: css(canvasPreviewEditor.strip),
		wrap: css(canvasPreviewBase.wrap),
		btn: css({ ...canvasPreviewBase.btn, ...canvasPreviewEditor.btn }),
		img: css({ ...canvasPreviewBase.img, ...canvasPreviewEditor.img }),
		loading: css({ ...canvasPreviewBase.loading, ...canvasPreviewEditor.loading }),
		caption: css({ ...canvasPreviewBase.caption, ...canvasPreviewEditor.caption }),
		delBtn: css(canvasPreviewBase.delBtn)
	},
	display: {
		strip: css(canvasPreviewDisplay.strip),
		wrap: css(canvasPreviewBase.wrap),
		btn: css(canvasPreviewBase.btn),
		img: css({ ...canvasPreviewBase.img, ...canvasPreviewDisplay.img }),
		loading: css({ ...canvasPreviewBase.loading, ...canvasPreviewDisplay.loading }),
		caption: css({ ...canvasPreviewBase.caption, ...canvasPreviewDisplay.caption }),
		delBtn: css(canvasPreviewBase.delBtn)
	}
};

const filePreviewBase = {
	row: {
		...rowGapSm,
		...subtleBorder,
		bg: 'scrapscache.surfaceSubtle',
		px: 'sm',
		py: 'xs'
	},
	badge: {
		...gridCenter,
		flexShrink: 0,
		bg: 'scrapscache.interactiveActive',
		fontWeight: 'strong'
	},
	size: { fontSize: 'micro', ...mutedText },
	openBtn: { ...flexFill, textAlign: 'left', ...interactive, ...subtleHover },
	removeBtn: {
		flexShrink: 0,
		rounded: 'pill',
		px: 'xs',
		py: '3xs',
		fontSize: 'label',
		...mutedText,
		...interactive,
		...subtleHover,
		_active: { transform: 'scale(0.92)' }
	}
} as const;
const filePreviewEditor = {
	list: {
		...column,
		flex: 1,
		minH: 0,
		gap: 'xs',
		overflowY: 'auto',
		px: 'md',
		pb: 'sm',
		alignItems: 'stretch'
	},
	row: { rounded: 'card' },
	badge: { ...square('2rem'), rounded: 'control', fontSize: 'micro', letterSpacing: 'wide' },
	title: { ...truncateText, fontSize: 'body' }
} as const;
const filePreviewDisplay = {
	list: { ...column, mt: 'sm', gap: '2xs' },
	row: { w: 'full', rounded: 'control', textAlign: 'left' },
	badge: { h: '1.75rem', w: '1.75rem', rounded: 'compact', fontSize: 'tiny' },
	title: { ...truncateText, ...flexFill, fontSize: 'label' }
} as const;
const filePreviewShared = {
	size: css(filePreviewBase.size),
	address: css({ ...filePreviewBase.size, ...truncateText }),
	openBtn: css(filePreviewBase.openBtn),
	removeBtn: css(filePreviewBase.removeBtn)
};
export const filePreview = {
	editor: {
		list: css(filePreviewEditor.list),
		row: css({ ...filePreviewBase.row, ...filePreviewEditor.row }),
		badge: css({ ...filePreviewBase.badge, ...filePreviewEditor.badge }),
		title: css(filePreviewEditor.title),
		...filePreviewShared
	},
	display: {
		list: css(filePreviewDisplay.list),
		row: css({ ...filePreviewBase.row, ...filePreviewDisplay.row }),
		badge: css({ ...filePreviewBase.badge, ...filePreviewDisplay.badge }),
		title: css(filePreviewDisplay.title),
		...filePreviewShared
	}
};

const linkBadgeBase = {
	...filePreviewBase.badge
} as const;
export const linkBadge = {
	editor: css({ ...linkBadgeBase, ...filePreviewEditor.badge }),
	display: css({ ...linkBadgeBase, ...filePreviewDisplay.badge }),
	glyph: css({ stroke: 'currentColor', opacity: 0.85 })
};

const photoPreviewBase = {
	strip: { display: 'flex', overflowX: 'auto' },
	wrap: { flexShrink: 0 },
	btn: { display: 'block', overflow: 'hidden', rounded: 'card' },
	img: { w: 'auto', objectFit: 'cover' },
	skeleton: {
		flexShrink: 0,
		animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
		rounded: 'card',
		bg: 'scrapscache.interactiveActive'
	},
	delBtn: {
		position: 'absolute',
		right: 'xs',
		top: 'xs',
		...gridCenter,
		...square('1.5rem'),
		rounded: 'pill',
		bg: 'scrapscache.mediaSurfaceMuted',
		color: 'scrapscache.mediaText',
		...interactive,
		...mediaHover,
		_active: { transform: 'scale(0.92)' }
	}
} as const;
const photoPreviewEditor = {
	strip: { ...sidewaysScroller, alignItems: 'center', gap: 'sm', px: 'md', pb: 'sm' },
	wrap: { position: 'relative' },
	btn: { h: '8rem' },
	img: { h: '8rem', maxW: '15rem' },
	skeleton: { h: '8rem', w: '8rem' }
} as const;
const photoPreviewEditorFill = {
	strip: { alignItems: 'stretch', minH: 0, flex: '1', pb: 'sm' },
	wrap: { h: 'full' },
	btn: { h: 'full' },
	img: { h: 'full', w: 'full', minW: 0, maxW: 'none' },
	skeleton: { aspectRatio: '1 / 1', h: 'full' }
} as const;
const photoPreviewDisplay = {
	strip: { mt: 'sm', gap: 'xs' },
	wrap: { display: 'block', overflow: 'hidden', rounded: 'control' },
	img: { h: '6rem', maxW: '10rem', rounded: 'card' },
	skeleton: { h: '6rem', w: '6rem' }
} as const;
export const photoPreview = {
	editor: {
		strip: css({ ...photoPreviewBase.strip, ...photoPreviewEditor.strip }),
		wrap: css({ ...photoPreviewBase.wrap, ...photoPreviewEditor.wrap }),
		btn: css({ ...photoPreviewBase.btn, ...photoPreviewEditor.btn, ...interactive }),
		img: css({ ...photoPreviewBase.img, ...photoPreviewEditor.img }),
		skeleton: css({ ...photoPreviewBase.skeleton, ...photoPreviewEditor.skeleton }),
		delBtn: css(photoPreviewBase.delBtn)
	},
	editorFill: {
		strip: css({
			...photoPreviewBase.strip,
			...photoPreviewEditor.strip,
			...photoPreviewEditorFill.strip
		}),
		wrap: css({
			...photoPreviewBase.wrap,
			...photoPreviewEditor.wrap,
			...photoPreviewEditorFill.wrap
		}),
		btn: css({
			...photoPreviewBase.btn,
			...photoPreviewEditor.btn,
			...photoPreviewEditorFill.btn,
			...interactive
		}),
		img: css({ ...photoPreviewBase.img, ...photoPreviewEditor.img, ...photoPreviewEditorFill.img }),
		skeleton: css({
			...photoPreviewBase.skeleton,
			...photoPreviewEditor.skeleton,
			...photoPreviewEditorFill.skeleton
		}),
		delBtn: css(photoPreviewBase.delBtn)
	},
	display: {
		strip: css({ ...photoPreviewBase.strip, ...photoPreviewDisplay.strip }),
		wrap: css({ ...photoPreviewBase.wrap, ...photoPreviewDisplay.wrap }),
		btn: css(photoPreviewBase.btn),
		img: css({ ...photoPreviewBase.img, ...photoPreviewDisplay.img }),
		skeleton: css({ ...photoPreviewBase.skeleton, ...photoPreviewDisplay.skeleton }),
		delBtn: css(photoPreviewBase.delBtn)
	}
};

// Fullscreen themes are fixed by their host component, so keep them as static
// slot maps instead of a runtime SVA.
const fullscreenPhoto = {
	shell: {
		position: 'absolute',
		...fullscreenShell,
		bg: 'scrapscache.mediaSurface',
		color: 'scrapscache.mediaText'
	},
	// In the flow, so a tall photo ends below it instead of running under it.
	header: {
		position: 'relative',
		zIndex: 20,
		flexShrink: 0,
		...rowCenter,
		h: '3.5rem',
		justifyContent: 'space-between',
		gap: 'md',
		bgGradient: 'to-b',
		gradientFrom: 'black/75',
		gradientTo: 'transparent',
		px: 'md',
		py: 'sm',
		backdropFilter: 'blur(2px)'
	},
	title: {
		...flexTruncate,
		fontSize: 'body',
		fontWeight: 'interactive',
		color: 'scrapscache.mediaTextStrong'
	},
	notice: {
		px: 'lg',
		pb: 'md',
		textAlign: 'center',
		fontSize: 'label',
		color: 'scrapscache.mediaDanger'
	}
} as const;
const fullscreenAttachment = {
	shell: {
		// Inside its layer, which leaves the safe areas free; fixed would run under them.
		position: 'absolute',
		...fullscreenShell,
		bg: 'scrapscache.bg'
	},
	header: {
		...rowCenter,
		flexShrink: 0,
		gap: 'md',
		borderBottomWidth: 'hairline',
		borderColor: 'scrapscache.border',
		px: 'md',
		py: 'sm'
	},
	title: { ...flexTruncate, fontSize: 'body', fontWeight: 'interactive' },
	notice: {
		display: 'grid',
		flex: '1',
		placeItems: 'center',
		p: '2xl',
		fontSize: 'body',
		color: 'scrapscache.textMuted'
	},
	actionError: {
		px: 'lg',
		py: 'sm',
		textAlign: 'center',
		fontSize: 'label',
		color: 'scrapscache.overdue'
	}
} as const;
export const fullscreen = {
	photo: {
		shell: css(fullscreenPhoto.shell),
		header: css(fullscreenPhoto.header),
		title: css(fullscreenPhoto.title),
		notice: css(fullscreenPhoto.notice)
	},
	attachment: {
		shell: css(fullscreenAttachment.shell),
		header: css(fullscreenAttachment.header),
		title: css(fullscreenAttachment.title),
		notice: css(fullscreenAttachment.notice),
		actionError: css(fullscreenAttachment.actionError)
	}
};

// Static view contracts stay class maps; CVA below is reserved for live state.
export const kanbanViewStyles = {
	// Under the phone bar's own title the board name would sit a whole gap lower;
	// the board row moves up to the bar there.
	page: css({ pt: { base: 0, md: 'lg' }, pb: '3xl' }),
	controls: css({
		position: 'relative',
		mb: { base: 'sm', md: 'lg' },
		minH: '2.5rem',
		...rowCenter,
		gap: 'sm'
	}),
	boardFilterTrigger: css({ flexShrink: 0 }),
	filterActive: css({ bg: 'scrapscache.accentSubtle', color: 'scrapscache.accentHover' }),
	boardFilterGroup: flex({ ...filterPanel, mb: 'lg', w: 'min(24rem, 100%)' }),
	// The trigger and the rename field share one box, so renaming never nudges the board.
	boardTrigger: css({
		...rowCenter,
		minW: 0,
		maxW: 'full',
		h: '2.5rem',
		gap: 'xs',
		ml: '-sm',
		rounded: 'control',
		px: 'sm',
		textStyle: 'heading',
		outline: 'none',
		...clickable,
		touchAction: 'manipulation',
		WebkitTapHighlightColor: 'transparent',
		transition: 'background-color 120ms ease',
		...subtleHover,
		'&[data-state=open]': { bg: 'scrapscache.interactiveHover' }
	}),
	boardName: css(truncateText),
	boardChevron: css({
		flexShrink: 0,
		...iconSm,
		...mutedText,
		transition: 'transform 150ms ease',
		'[data-state=open] > &': { transform: 'rotate(180deg)' }
	}),
	boardInput: css({
		w: '20rem',
		maxW: 'full',
		h: '2.5rem',
		ml: '-sm',
		rounded: 'control',
		bg: 'scrapscache.interactiveHover',
		px: 'sm',
		textStyle: 'heading'
	}),
	// Ark copies the content's z-index onto the positioner, so it lives here.
	boardMenuContent: css({
		zIndex: 30,
		w: '16rem',
		maxH: '24rem',
		overflowY: 'auto',
		py: '2xs',
		outline: 'none'
	}),
	boardMenuGroupLabel: css({
		px: 'md',
		pt: 'xs',
		pb: '2xs',
		textStyle: 'overline'
	}),
	boardMenuName: css({ minW: 0, flex: '1', ...truncateText }),
	boardMenuCheck: css({ flexShrink: 0, ...iconSm, color: 'scrapscache.accent' }),
	boardMenuSeparator: css({
		my: '2xs',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border'
	}),
	boardMenuDanger: css({
		color: 'scrapscache.danger',
		_hoverable: { bg: 'scrapscache.dangerSubtle' }
	}),
	deletePositioner: css({
		position: 'absolute',
		inset: 0,
		display: 'flex',
		alignItems: { base: 'flex-end', sm: 'center' },
		justifyContent: 'center',
		p: 'lg'
	}),
	columnsContainer: css({
		display: 'block',
		mx: '-1rem',
		overflowX: 'auto',
		overscrollBehaviorX: 'contain',
		px: 'lg',
		pb: 'lg',
		// A phone board rests on a column; a swipe from a card turns it off while it runs.
		scrollSnapType: { base: 'x mandatory', md: 'none' },
		scrollPaddingInline: 'lg',
		'&[data-kanban-panning]': { scrollSnapType: 'none' }
	}),
	columnsTrack: flex({ minW: 'max-content', align: 'flex-start', gap: 'md' }),
	column: css({
		...kanbanColumnSize,
		// On a phone the next column shows at the edge, so the rest of the board is in
		// sight; a wide phone (the open iPhone Duo) keeps the lanes at a lane's width
		// rather than one huge column.
		w: { base: 'min(calc(var(--app-frame-width) - 4rem), 26rem)', md: kanbanColumnSize.w },
		scrollSnapAlign: { base: 'start', md: 'none' },
		rounded: 'sheet',
		bg: 'scrapscache.surfaceSubtle',
		p: 'md'
	}),
	columnTarget: css({
		boxShadow:
			'inset 0 0 0 2px color-mix(in srgb, token(colors.scrapscache.accent) 35%, transparent)'
	}),
	// As tall as with the column's menu button, which Unsorted does not have, so the
	// first cards of all columns line up.
	colHeader: css({
		mb: 'sm',
		...rowGapSm,
		px: '2xs',
		pt: '2xs',
		minH: 'calc(2rem + token(spacing.2xs))'
	}),
	colTitleGroup: css({ minW: 0, flex: '1', display: 'flex', flexDirection: 'column', gap: '3xs' }),
	colTitle: css({ minW: 0, ...truncateText, textStyle: 'bodyStrong' }),
	// The first run's panel, beside the Backlog where the label columns would be.
	starter: css({
		...kanbanColumnSize,
		rounded: 'sheet',
		borderWidth: 'hairline',
		borderStyle: 'dashed',
		borderColor: 'scrapscache.border',
		p: 'md',
		display: 'flex',
		flexDirection: 'column',
		gap: 'sm'
	}),
	starterTitle: css({ textStyle: 'bodyStrong' }),
	starterText: css({ textStyle: 'caption', ...mutedText }),
	starterChoices: css({
		display: 'flex',
		flexDirection: 'column',
		gap: 'xs',
		alignItems: 'stretch'
	}),
	newLabelInput: css({ w: 'full', mt: 'md' }),
	renameError: css({ mt: 'sm' }),
	cardsList: css({ position: 'relative', ...column, gap: 'md' }),
	dropSlot: css({
		...cardRadius,
		borderWidth: 'strong',
		borderStyle: 'dashed',
		borderColor: 'color-mix(in srgb, token(colors.scrapscache.accent) 45%, transparent)',
		bg: 'color-mix(in srgb, token(colors.scrapscache.accent) 8%, transparent)'
	}),
	emptyDrop: css({
		...cardRadius,
		borderWidth: 'hairline',
		borderStyle: 'dashed',
		borderColor: 'scrapscache.borderSubtle',
		px: 'md',
		py: 'xl',
		textAlign: 'center',
		textStyle: 'caption'
	}),
	// Not positioned: its menu would then be clipped by the board's own scroll box.
	addColWrap: css({ ...kanbanColumnSize, pt: '2xs' }),
	filterHeader: css({ ...rowCenter, justifyContent: 'space-between', gap: 'sm' }),
	// Show only / Hide: a two-way switch on the panel surface, not a list of options.
	actionSegment: css({
		...rowCenter,
		gap: '3xs',
		...cardRadius,
		bg: 'scrapscache.controlSubtle',
		p: '3xs'
	}),
	actionSegmentItem: css({
		...clickable,
		rounded: 'compact',
		px: 'sm',
		py: '2xs',
		textStyle: 'button',
		outline: 'none',
		transition: 'background-color 120ms ease, color 120ms ease',
		'&[data-state=unchecked]': {
			...mutedText,
			_hoverable: { color: 'scrapscache.text' }
		},
		'&[data-state=checked]': {
			bg: 'scrapscache.surface',
			color: 'scrapscache.text',
			boxShadow: 'sm'
		}
	}),
	filterSummary: css({ ...truncateText, px: '2xs', textStyle: 'micro' }),
	/** The one filter: labels as toggle chips, then Show only / Hide and the count. */
	filterChips: css({ display: 'flex', flexWrap: 'wrap', gap: 'xs' }),
	filterChip: css({
		...rowCenter,
		gap: '2xs',
		h: '2rem',
		px: 'md',
		rounded: 'pill',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		color: 'scrapscache.text',
		textStyle: 'label',
		cursor: 'pointer',
		outline: 'none',
		transition: 'background-color 120ms ease, border-color 120ms ease, color 120ms ease',
		_hoverable: { bg: 'scrapscache.interactiveHover' },
		_touch: { h: '2.75rem' },
		'&[aria-pressed="true"]': {
			bg: 'scrapscache.accentSubtle',
			borderColor: 'scrapscache.accent',
			color: 'scrapscache.accent'
		},
		'&:focus-visible': { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' }
	}),
	filterFoot: css({ ...rowCenter, justifyContent: 'space-between', gap: 'sm' }),
	filterCount: css({ textStyle: 'caption', ...mutedText, whiteSpace: 'nowrap' }),
	/** The count beside a column's name. */
	colCount: css({ textStyle: 'caption', ...mutedText, fontVariantNumeric: 'tabular-nums' }),
	colMenuContent: css({ zIndex: 30, minW: '13rem', py: '2xs', outline: 'none' }),
	colMenuCaption: css({ px: 'md', pt: '3xs', pb: 'xs', textStyle: 'micro', ...mutedText }),
	/** The phone's tab row: the column tabs scroll, the add-column control stays at the end. */
	phoneTabsRow: css({
		display: 'flex',
		alignItems: 'center',
		gap: 'xs',
		mx: '-1rem',
		px: 'lg',
		mb: 'sm'
	}),
	columnTabs: css({ display: 'flex', gap: 'xs', flex: '1', minW: 0, overflowX: 'auto', py: '2xs' }),
	addColCompact: css({ flexShrink: 0, h: '2.75rem', minW: '2.75rem', px: 'sm', rounded: 'pill' }),
	/** On a phone the first-run panel sits above the board, not beside its first column. */
	starterPhone: css({ mb: 'md' }),
	/** A phone column's tab: lit for the column in view, it brings its column up and takes a dropped card. */
	columnTab: css({
		...rowCenter,
		gap: '2xs',
		flexShrink: 0,
		h: '2.75rem',
		px: 'md',
		rounded: 'pill',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		color: 'scrapscache.text',
		textStyle: 'label',
		whiteSpace: 'nowrap',
		cursor: 'pointer',
		outline: 'none',
		transition: 'background-color 120ms ease, border-color 120ms ease, box-shadow 120ms ease',
		'&[aria-current="true"]': {
			bg: 'scrapscache.accentSubtle',
			borderColor: 'scrapscache.accent',
			color: 'scrapscache.accent'
		},
		'&[data-drop-target]': {
			boxShadow: '0 0 0 2px token(colors.scrapscache.accent)'
		},
		'&:focus-visible': { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' }
	}),
	/** Laid over the board's name row while a card is carried, so nothing under it moves. */
	columnTabHint: css({
		...rowCenter,
		position: 'absolute',
		inset: 0,
		bg: 'scrapscache.bg',
		textStyle: 'caption',
		...mutedText,
		pointerEvents: 'none'
	}),
	explain: css({ textStyle: 'caption' }),
	tagPickerPositioner: css({ zIndex: 30, w: 'var(--reference-width)' }),
	tagPickerContent: css({ maxH: '16rem', overflowY: 'auto', py: '2xs' }),
	/** The phone's "+" is a 44 px square, too narrow to size its menu: the menu takes its own width. */
	tagPickerPositionerCompact: css({ zIndex: 30 }),
	tagPickerContentCompact: css({ minW: '13rem', maxW: 'calc(var(--app-frame-width) - 2rem)' }),
	dragGhost: css({
		position: 'fixed',
		top: 0,
		left: 0,
		zIndex: 200,
		pointerEvents: 'none',
		willChange: 'transform'
	}),
	dragGhostCard: css({
		...cardRadius,
		transform: 'scale(1) rotate(0deg)',
		boxShadow: 'kanbanDrag',
		transition: 'transform 160ms cubic-bezier(0.2, 0.8, 0.3, 1.1), box-shadow 160ms ease',
		'&[data-lifted=true]': {
			transform: 'scale(1.04) rotate(-1.5deg)',
			boxShadow: 'kanbanDragLifted'
		},
		_motionReduce: { transition: 'none' }
	})
};

// WorkspaceRow contracts
export const workspaceStyles = {
	row: css({
		position: 'relative',
		rounded: 'row',
		overflow: 'visible',
		'& button:disabled': { opacity: 0.55 },
		'&.editing .front': { bg: 'scrapscache.interactiveHover' },
		'@media (hover: hover)': { '&:hover .front': { bg: 'scrapscache.interactiveHover' } }
	}),
	frontBase: css({
		position: 'relative',
		zIndex: 1,
		display: 'flex',
		alignItems: 'stretch',
		rounded: 'row',
		bg: 'scrapscache.surface',
		'&.active': {
			bg: 'scrapscache.interactiveHover',
			'&::before': {
				content: '""',
				position: 'absolute',
				top: 'list',
				bottom: 'list',
				left: 0,
				w: '3px',
				borderTopRightRadius: 'marker',
				borderBottomRightRadius: 'marker',
				bg: 'scrapscache.accent'
			}
		}
	}),
	select: css({
		...workspaceContent,
		py: 'md',
		pl: 'md',
		pr: 'md'
	}),
	menu: css({ display: 'grid', gap: '3xs', p: 'xs' }),
	manageRow: css({
		...rowGapMd,
		w: 'full',
		...clickable,
		rounded: 'action',
		px: 'sm',
		py: 'action',
		textAlign: 'left',
		fontSize: 'compact',
		_hoverable: { bg: 'scrapscache.interactiveHover' },
		'& span': { minW: 0, flex: '1' },
		'& small': { display: 'block', mt: '3xs', ...mutedText, textStyle: 'caption' }
	}),
	chevron: css({ display: 'grid', transition: 'transform 160ms ease' }),
	chevronOpen: css({ transform: 'rotate(180deg)' }),
	panel: css({
		...workspaceContent,
		p: 'md',
		// Neutral: the one confirm here, stop syncing, deletes nothing.
		'&.confirm': {
			bg: 'scrapscache.surfaceSubtle',
			rounded: 'row',
			flexWrap: { base: 'wrap' },
			'& .panel-actions': { w: { base: '100%' }, justifyContent: { base: 'flex-end' } }
		}
	}),
	glyph: css({ ...gridCenter, flexShrink: 0, ...mutedText }),
	content: css(flexFill),
	caption: css({ display: 'block', mt: '3xs', textStyle: 'caption' })
};

const wheelItemBase = { ...flexCenter, fontVariantNumeric: 'tabular-nums', ...clickable };
export const wheelItem = {
	center: css({ ...wheelItemBase, textStyle: 'subtitleStrong', color: 'scrapscache.text' }),
	adjacent: css({ ...wheelItemBase, textStyle: 'button', ...mutedText }),
	far: css({ ...wheelItemBase, fontSize: 'body', ...mutedText, opacity: 0.4 })
};

// ReminderLabel contracts

const overdueLabel = {
	bg: 'scrapscache.overdueStrong',
	fontWeight: 'interactive',
	color: 'scrapscache.mediaText'
} as const;
const inlineOverdueLabel = { fontWeight: 'interactive', color: 'scrapscache.overdue' } as const;

export const reminderRoot = cva({
	base: {
		display: 'inline-flex',
		alignItems: 'center',
		gap: '2xs',
		textStyle: 'caption'
	},
	variants: {
		variant: {
			strip: { w: 'full', borderTopRadius: 'lg', px: 'md', py: '2xs' },
			chip: { maxW: 'full', rounded: 'pill', px: 'list', py: '2xs' },
			inline: {}
		},
		overdue: {
			true: {}
		}
	},
	compoundVariants: [
		{
			variant: 'strip',
			overdue: false,
			css: { bg: 'scrapscache.surfaceSubtle', ...mutedText }
		},
		{ variant: 'strip', overdue: true, css: overdueLabel },
		{
			variant: 'chip',
			overdue: false,
			css: { bg: 'scrapscache.interactiveActive', ...mutedText }
		},
		{ variant: 'chip', overdue: true, css: overdueLabel },
		{ variant: 'inline', overdue: false, css: mutedText },
		{ variant: 'inline', overdue: true, css: inlineOverdueLabel }
	]
});

// Trash contracts
export const trashCountdownRow = cva({
	base: {
		display: 'flex',
		alignItems: 'center',
		gap: '2xs',
		px: 'md',
		pb: 'sm',
		textStyle: 'caption',
		...mutedText
	},
	variants: {
		soon: {
			true: inlineOverdueLabel,
			false: {}
		}
	}
});

export const trashViewStyles = {
	banner: css({
		display: 'flex',
		alignItems: 'center',
		gap: 'sm',
		mb: 'lg',
		px: 'md',
		py: 'sm',
		rounded: 'card',
		bg: 'scrapscache.surfaceSubtle',
		textStyle: 'body',
		color: 'scrapscache.text'
	}),
	/** On the narrowest phones it takes up the gap before it, so asking never adds a line and moves the cards. */
	question: css({ whiteSpace: 'nowrap', ml: '-lg' }),
	/**
	 * No answers where "Empty trash" was pressed, as wide as that was: Yes stands clear of
	 * the spot. Large text on a narrow phone takes that width back, or No would leave the screen.
	 */
	keep: css({ w: '6.25rem', flexShrink: 1 })
};

/** Under the eye on a hidden preview: the blur has a name, so it is not mistaken for a lock. */
export const secretPreviewCaption = css({
	textStyle: 'captionStrong',
	...mutedText,
	_dark: { textShadow: '0 1px 2px rgb(0 0 0 / 0.35)' }
});

/** The banner above the feed that speaks up only when sync needs something. */
export const syncAttentionStyles = {
	wrap: css({ px: 'lg', pt: 'sm', flexShrink: 0 }),
	banner: cva({
		base: {
			display: 'flex',
			alignItems: 'center',
			flexWrap: 'wrap',
			gap: 'sm',
			px: 'md',
			py: 'sm',
			rounded: 'card',
			borderWidth: 'hairline',
			textStyle: 'body',
			color: 'scrapscache.text'
		},
		variants: {
			tone: {
				danger: { bg: 'scrapscache.dangerSubtle', borderColor: 'scrapscache.danger' },
				warning: { bg: 'scrapscache.warningSubtle', borderColor: 'scrapscache.warning' },
				muted: { bg: 'scrapscache.surfaceSubtle', borderColor: 'scrapscache.border' }
			}
		}
	}),
	iconTone: {
		danger: css({ flexShrink: 0, color: 'scrapscache.danger' }),
		warning: css({ flexShrink: 0, color: 'scrapscache.warning' }),
		muted: css({ flexShrink: 0, ...mutedText })
	},
	text: css({ flex: '1', minW: '12rem' }),
	title: css({ fontWeight: 'strong', mr: 'xs' }),
	actions: css({ display: 'flex', gap: 'xs', flexShrink: 0, ml: 'auto' })
};

// PhotoFullscreen contracts are static classes; finite state choices use explicit maps.
export const photoStyles = {
	cropRoot: css({
		position: 'relative',
		zIndex: 1,
		...flexPane,
		...column,
		'& [data-part="viewport"]': {
			position: 'relative',
			overflow: 'visible',
			touchAction: 'none',
			userSelect: 'none'
		},
		'& [data-part="image"]': { position: 'absolute', maxWidth: 'none', userSelect: 'none' },
		'& [data-part="selection"]': {
			boxShadow: 'cropMask',
			outlineWidth: '1.5px',
			outlineStyle: 'solid',
			outlineColor: 'scrapscache.mediaOutline'
		},
		'& [data-part="handle"]': {
			...gridCenter,
			zIndex: 10,
			background: 'transparent',
			touchAction: 'none',
			userSelect: 'none',
			WebkitUserSelect: 'none',
			WebkitTapHighlightColor: 'transparent'
		},
		'& [data-part="handle"][data-position="nw"], & [data-part="handle"][data-position="ne"], & [data-part="handle"][data-position="se"], & [data-part="handle"][data-position="sw"]':
			{ w: '3.5rem', h: '3.5rem', zIndex: 20 },
		'& [data-part="handle"][data-position="n"], & [data-part="handle"][data-position="s"]': {
			h: '3.5rem',
			zIndex: 10
		},
		'& [data-part="handle"][data-position="w"], & [data-part="handle"][data-position="e"]': {
			w: '3.5rem',
			zIndex: 10
		},
		'& [data-part="handle"]:hover .crop-knob, & [data-part="handle"]:active .crop-knob': {
			transform: 'scale(1.35)',
			boxShadow: 'cropHandle'
		},
		'& [data-part="grid"][data-axis="horizontal"]': {
			borderBottomWidth: 'hairline',
			borderTopWidth: 'hairline',
			borderColor: 'scrapscache.mediaBorderStrong'
		},
		'& [data-part="grid"][data-axis="vertical"]': {
			borderLeftWidth: 'hairline',
			borderRightWidth: 'hairline',
			borderColor: 'scrapscache.mediaBorderStrong'
		}
	}),
	cropCol: flex({ direction: 'column', ...flexPane }),
	cropHeader: hstack({
		position: 'relative',
		flexShrink: 0,
		justifyContent: 'space-between',
		borderBottomWidth: 'hairline',
		borderColor: 'scrapscache.mediaBorder',
		bg: 'scrapscache.mediaSurfaceStrong',
		px: 'md',
		py: 'sm',
		backdropFilter: 'blur(12px)'
	}),
	cropSep: css({
		mx: { base: '3xs', sm: '2xs' },
		h: '1rem',
		w: '1px',
		bg: 'scrapscache.mediaControlActive'
	}),
	cropRatioDesktop: center({
		position: 'absolute',
		left: '50%',
		transform: 'translateX(-50%)',
		display: { base: 'none', sm: 'flex' }
	}),
	cropRadioRoot: hstack({
		gap: '3xs',
		...cardRadius,
		bg: 'scrapscache.mediaControlHover',
		p: '3xs',
		fontSize: 'label'
	}),
	cropRadioItem: css({
		...clickable,
		rounded: 'compact',
		px: 'list',
		py: '2xs',
		...mediaInteractive,
		'&[data-state=checked]': {
			bg: 'scrapscache.mediaText',
			fontWeight: 'heading',
			color: 'scrapscache.mediaSurface',
			boxShadow: 'sm'
		},
		'&[data-state=unchecked]': { color: 'scrapscache.mediaTextSoft', ...mediaHover },
		'&[data-disabled]': { pointerEvents: 'none', opacity: 0.5 }
	}),
	cropReset: css({
		...controlRadius,
		px: 'list',
		py: 'xs',
		textStyle: 'label',
		color: 'scrapscache.mediaTextMuted',
		...interactive,
		...mediaInteractive,
		_disabled: { opacity: 0.3, pointerEvents: 'none' }
	}),
	cropSave: css({ minW: '5.25rem', px: 'md', py: 'xs', textStyle: 'button' }),
	cropRatioMobile: center({
		display: { base: 'flex', sm: 'none' },
		gap: '2xs',
		flexShrink: 0,
		borderBottomWidth: 'hairline',
		borderColor: 'scrapscache.mediaBorderFaint',
		bg: 'scrapscache.mediaSurfaceMuted',
		px: 'md',
		py: 'xs'
	}),
	cropViewport: center({
		position: 'relative',
		...flexPane,
		p: { base: 'sm', sm: '2xl' },
		overflow: 'hidden'
	}),
	cropImgWrap: css({ position: 'relative', flexShrink: 0, overflow: 'visible', boxShadow: '2xl' }),
	/** A zoomed photo stays inside its frame, though the crop's handles reach past it. */
	cropImgClip: css({ position: 'absolute', inset: 0, overflow: 'hidden' }),
	cropImg: css({
		objectFit: 'fill',
		display: 'block',
		userSelect: 'none',
		pointerEvents: 'none'
	}),
	cropTool: css({
		...square('2.25rem'),
		...controlRadius,
		color: 'scrapscache.mediaTextSoft',
		...mediaInteractive,
		_disabled: {
			opacity: 0.35,
			cursor: 'not-allowed',
			pointerEvents: 'auto',
			_hoverable: { bg: 'transparent', color: 'scrapscache.mediaTextSoft' }
		}
	}),
	viewerStage: css({ position: 'relative', ...flexPane }),
	viewerCenter: center({
		pointerEvents: 'none',
		// Laid over the stage: the arrows' wrappers before it take a line in the flow.
		position: 'absolute',
		inset: 0,
		zIndex: 1,
		px: 'lg'
	}),
	viewerImage: css({
		pointerEvents: 'auto',
		maxH: 'full',
		maxW: 'full',
		userSelect: 'none',
		objectFit: 'contain'
	}),
	viewerBackdrop: css({ position: 'absolute', inset: 0, cursor: 'zoom-out' }),
	viewerThumbStrip: css({
		position: 'relative',
		zIndex: 1,
		display: 'flex',
		flexShrink: 0,
		gap: 'sm',
		...sidewaysScroller,
		bgGradient: 'to-t',
		gradientFrom: 'black/85',
		gradientTo: 'transparent',
		px: 'lg',
		pb: 'md',
		pt: 'sm'
	}),
	viewerThumbImg: css({ ...fullSize, objectFit: 'cover' }),
	viewerTitleSize: css({ ml: '2xs', textStyle: 'caption', color: 'scrapscache.mediaTextFaint' })
};

const cropKnobBase = {
	bg: 'scrapscache.mediaText',
	boxShadow: 'cropKnob',
	pointerEvents: 'none',
	transition: 'transform 0.15s ease, box-shadow 0.15s ease'
} as const;
export const photoCropKnob = {
	corner: css({ ...cropKnobBase, ...square('0.75rem'), rounded: 'knob' }),
	edgeH: css({ ...cropKnobBase, h: '0.25rem', w: '1.5rem', rounded: 'pill' }),
	edgeV: css({ ...cropKnobBase, h: '1.5rem', w: '0.25rem', rounded: 'pill' })
};

const ratioMobileBtnBase = {
	rounded: 'compact',
	px: 'sm',
	py: '3xs',
	fontSize: 'label',
	...colorTransition,
	cursor: 'pointer'
} as const;
export const photoRatioMobileBtn = {
	active: css({
		...ratioMobileBtnBase,
		bg: 'scrapscache.mediaText',
		fontWeight: 'heading',
		color: 'scrapscache.mediaSurface'
	}),
	inactive: css({
		...ratioMobileBtnBase,
		color: 'scrapscache.mediaTextMuted',
		_hoverable: { bg: 'scrapscache.mediaControlHover', color: 'scrapscache.mediaText' }
	})
};

const photoNavArrowBase = {
	...absoluteCenterY,
	zIndex: 20,
	display: { base: 'none', sm: 'grid' },
	...square('2.75rem'),
	placeItems: 'center',
	rounded: 'pill',
	bg: 'scrapscache.mediaSurfaceSoft',
	color: 'scrapscache.mediaTextStrong',
	boxShadow: 'md',
	backdropFilter: 'blur(4px)',
	...colorTransition,
	cursor: 'pointer',
	touchAction: 'manipulation',
	_hoverable: { bg: 'scrapscache.mediaSurfaceHover', color: 'scrapscache.mediaText' }
} as const;
export const photoNavArrow = {
	left: css({ ...photoNavArrowBase, left: 'md' }),
	right: css({ ...photoNavArrowBase, right: 'md' })
};

const photoThumbBtnBase = {
	...square('3.5rem'),
	flexShrink: 0,
	overflow: 'hidden',
	rounded: 'control',
	touchAction: 'manipulation',
	transition: 'opacity 120ms ease, box-shadow 120ms ease',
	cursor: 'pointer'
} as const;
export const photoThumbBtn = {
	active: css({
		...photoThumbBtnBase,
		opacity: 1,
		boxShadow: '0 0 0 2px token(colors.scrapscache.mediaText)'
	}),
	inactive: css({ ...photoThumbBtnBase, opacity: 0.5, _hoverable: { opacity: 0.85 } })
};

// Shared component contracts. Flat groups stay class maps; CVA is reserved for real variants.

export const backupStyles = {
	eyebrow: css({ textStyle: 'overline' }),
	description: css({ lineHeight: 'relaxed' }),
	form: css({ gap: 'lg' }),
	label: css({ display: 'block' }),
	fieldLabel: css({ display: 'block', mb: 'xs', textStyle: 'label', ...mutedText }),
	footer: css({ gap: 'sm', pt: '2xs' })
};

export const emptyStateStyles = {
	root: css({
		mx: 'auto',
		mt: '4xl',
		...column,
		maxW: '24rem',
		alignItems: 'center',
		px: 'lg',
		textAlign: 'center',
		...mutedText
	}),
	description: css({ mt: 'md', textStyle: 'bodyMuted' }),
	tagline: css({
		mt: 'md',
		textStyle: 'title',
		color: 'scrapscache.text',
		textWrap: 'balance'
	}),
	action: css({ mt: 'md' }),
	actions: css({
		mt: 'md',
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'center',
		gap: 'sm'
	}),
	/** A small button whose words may take a few lines. */
	longAction: css({
		h: 'auto',
		minH: '2rem',
		maxW: 'full',
		py: '2xs',
		overflowWrap: 'anywhere'
	})
};

export const reminderAlertStyles = {
	root: flex({
		pointerEvents: 'none',
		position: 'fixed',
		insetX: 0,
		zIndex: 70,
		direction: 'column',
		align: 'center',
		gap: 'sm',
		px: 'md'
	}),
	card: flex({
		pointerEvents: 'auto',
		w: 'full',
		maxW: '28rem',
		align: 'flex-start',
		gap: 'md',
		rounded: 'sheet',
		...border,
		bg: 'scrapscache.surface',
		px: 'md',
		py: 'md',
		boxShadow: '2xl'
	}),
	icon: css({ mt: '3xs', ...iconMd, flexShrink: 0, color: 'scrapscache.accent' }),
	content: css({ minW: 0, flex: '1', textAlign: 'left', ...clickable }),
	title: css({ ...truncateText, textStyle: 'bodyStrong' }),
	subtitle: css({ textStyle: 'caption' }),
	dismissIcon: iconSmClass
};

/** A phone sheet's positioner and panel: the panel fills the screen with no card frame. */
const phonePositionerBase = { p: 0, alignItems: 'stretch' } as const;
const phonePanelBase = {
	maxW: 'none',
	maxH: 'none',
	h: 'full',
	rounded: 0,
	borderWidth: 0,
	boxShadow: 'none',
	position: 'relative',
	overflow: 'visible',
	// The panel ends at the home indicator, and iOS slides its keyboard over the page
	// while the panel already ends above it. It runs on below, or the page shows there.
	_after: {
		content: '""',
		position: 'absolute',
		top: '100%',
		insetX: 0,
		h: '100lvh',
		bg: 'inherit'
	}
} as const;

/** The command palette: a box over the app on a desktop, the whole screen on a phone. */
export const commandPaletteStyles = {
	panel: css({
		maxW: '34rem',
		maxH: 'min(34rem, calc(100% - var(--app-topbar-height) - 2rem))',
		overflow: 'hidden'
	}),
	/** iPhone Duo's column stays in use beside the palette, so only the frame dims. */
	columnBackdrop: css({ position: 'absolute' }),
	phonePositioner: css(phonePositionerBase),
	phonePanel: css({ ...phonePanelBase, bg: 'scrapscache.bg' }),
	inputRow: hstack({
		flexShrink: 0,
		h: '3.25rem',
		gap: 'sm',
		px: 'md',
		borderBottomWidth: 'hairline',
		borderColor: 'scrapscache.border'
	}),
	searchIcon: css({ ...iconMd, flexShrink: 0, ...mutedText }),
	input: css({ ...flexFill, h: 'full', textStyle: 'subtitle', fontWeight: 'body' }),
	results: css({ ...flexFill, overflowY: 'auto', overscrollBehavior: 'contain', py: '2xs' }),
	group: css({
		py: '2xs',
		'& + &': { borderTopWidth: 'hairline', borderColor: 'scrapscache.borderSubtle' }
	}),
	groupLabel: css({ px: 'md', pt: 'xs', pb: '2xs', textStyle: 'overline', ...mutedText }),
	option: hstack({
		gap: 'sm',
		px: 'md',
		py: 'xs',
		minH: { base: '2.75rem', _touch: '3.25rem' },
		cursor: 'pointer',
		outline: 'none',
		'&[aria-selected=true]': { bg: 'scrapscache.interactiveHover' }
	}),
	dot: css({
		...KEEP_COLORS,
		...iconSm,
		flexShrink: 0,
		rounded: 'full',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border'
	}),
	iconBox: css({
		...gridCenter,
		...square('1.75rem'),
		flexShrink: 0,
		rounded: 'control',
		bg: 'scrapscache.surfaceSubtle',
		...mutedText
	}),
	icon: css({ ...iconSm }),
	text: css({ ...flexFill, display: 'flex', flexDirection: 'column' }),
	title: css({ textStyle: 'body', fontWeight: 'interactive', truncate: true }),
	detail: css({ textStyle: 'caption', ...mutedText, truncate: true }),
	badge: css({
		flexShrink: 0,
		px: 'xs',
		py: '3xs',
		rounded: 'compact',
		bg: 'scrapscache.surfaceSubtle',
		textStyle: 'micro',
		...mutedText
	}),
	enter: css({ ...iconXs, flexShrink: 0, ...mutedText }),
	empty: css({ px: 'md', py: 'lg', textStyle: 'body', ...mutedText }),
	footer: hstack({
		flexShrink: 0,
		gap: 'md',
		px: 'md',
		py: 'xs',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		textStyle: 'caption',
		...mutedText,
		'& > span': { display: 'inline-flex', alignItems: 'center', gap: '3xs' }
	}),
	footerNote: css({ ml: 'auto' }),
	kbd: css({
		display: 'inline-grid',
		placeItems: 'center',
		minW: '1.25rem',
		h: '1.25rem',
		px: '2xs',
		rounded: 'compact',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surfaceSubtle',
		fontFamily: 'inherit',
		textStyle: 'micro',
		...mutedText
	})
};

/** A phone on its side: beside the screen's other rows the label list would get no height. */
const labelsScreenShort = '@media (max-height: 30rem)';

/** The phone's Labels screen, over the whole screen like the palette. */
export const labelsScreenStyles = {
	// The feed's full height, so the label list scrolls inside it and Archive and
	// Trash stay in reach at the foot of the screen. On a short screen the list shows
	// every label and the feed scrolls the whole screen.
	screen: css({
		h: 'full',
		display: 'flex',
		flexDirection: 'column',
		overflow: 'hidden',
		[labelsScreenShort]: { h: 'auto', overflow: 'visible' }
	}),
	panel: css({ [labelsScreenShort]: { h: 'auto', overflow: 'visible' } }),
	list: css({ [labelsScreenShort]: { flex: 'none', overflow: 'visible' } }),
	hint: css({ flexShrink: 0, px: 'lg', pt: 'sm', textStyle: 'caption', ...mutedText })
};

/**
 * The settings popover: three labelled sections, a segmented control per
 * appearance choice, and a device row that carries its status in a sentence
 * under its label. Phone sizes get 44 px controls and 48 px rows.
 */
export const settingsMenuStyles = {
	positioner: css({ zIndex: 30 }),
	// Zag puts the room under the trigger in --available-height; the app frame clips
	// anything taller, so the content scrolls within that rather than past the frame.
	popover: css({
		w: { base: 'calc(var(--app-frame-width) - 1rem)', sm: '20.625rem' },
		maxH: 'var(--available-height)',
		overflowY: 'auto',
		pt: '2xs',
		pb: 'xs'
	}),
	sectionLabel: css(MENU_SECTION_LABEL),
	section: css({
		'& + &': { borderTopWidth: 'hairline', borderColor: 'scrapscache.border', mt: 'xs' }
	}),
	/** A one-line action row: the menu item's height for a mouse, a 48 px row for touch. */
	row: css({ minH: { base: '2rem', _touch: '3rem' }, gap: 'list' }),
	/** A row with a sentence under its label; the menu item recipe's fixed height gives way. */
	deviceRow: css({
		h: 'auto',
		minH: { base: '2.5rem', _touch: '3rem' },
		alignItems: 'flex-start',
		py: 'xs',
		gap: 'list'
	}),
	deviceIcon: css({ ...iconSm, flexShrink: 0, mt: '2xs' }),
	deviceText: css({ ...flexFill, display: 'flex', flexDirection: 'column', gap: '3xs' }),
	deviceLabel: css({ textStyle: 'body' }),
	deviceChevron: css({ ...iconSm, flexShrink: 0, mt: '2xs', ...mutedText }),
	chevronOpen: css({ transform: 'rotate(180deg)' }),
	/** A language under the Reminder languages row, indented to the row's text. */
	languageItem: css({ pl: 'calc(token(spacing.md) + 1.5rem)' }),
	/** Room for the tick whether or not it shows, so the names line up. */
	languageCheck: css({ ...iconSm, flexShrink: 0, display: 'grid', placeItems: 'center' }),
	/** What the row's state means for the person, as a sentence. */
	status: css({ textStyle: 'caption', ...mutedText }),
	statusWarning: css({ textStyle: 'caption', color: 'scrapscache.warning' }),
	links: hstack({ px: 'md', py: { base: 'sm', _touch: 'md' }, gap: 'md', flexWrap: 'wrap' }),
	link: css(MENU_LINK),
	alert: css({ px: 'md', pb: 'sm', textStyle: 'label', color: 'scrapscache.danger' }),
	/** The iPhone app's server field under its row, indented to the row's text. */
	serverForm: hstack({ pl: 'calc(token(spacing.md) + 1.5rem)', pr: 'md', pb: 'sm', gap: 'sm' }),
	serverField: css({ ...flexFill, minW: 0 }),
	serverSave: css({
		flexShrink: 0,
		px: 'sm',
		textStyle: 'label',
		color: 'scrapscache.accent',
		rounded: 'compact',
		outline: 'none',
		_hoverable: { textDecoration: 'underline' },
		_focusVisible: { textDecoration: 'underline' }
	}),
	serverAlert: css({
		pl: 'calc(token(spacing.md) + 1.5rem)',
		pr: 'md',
		pb: 'sm',
		textStyle: 'caption',
		color: 'scrapscache.warning'
	})
};

/**
 * A page of Settings (Text and code, App icon): a box over the app on a desktop,
 * the whole screen on a phone. Each section is a card of rows.
 */
export const settingsPageStyles = {
	panel: css({
		maxW: '28rem',
		maxH: 'calc(100% - var(--app-topbar-height) - 2rem)',
		overflow: 'hidden',
		bg: 'scrapscache.bg'
	}),
	phonePositioner: css(phonePositionerBase),
	phonePanel: css(phonePanelBase),
	header: hstack({
		flexShrink: 0,
		h: '3.25rem',
		gap: 'xs',
		pl: 'lg',
		pr: 'xs',
		borderBottomWidth: 'hairline',
		borderColor: 'scrapscache.border'
	}),
	phoneHeader: css({ pl: 'xs' }),
	title: css({ ...flexFill, textStyle: 'heading' }),
	body: css({
		...flexFill,
		// A flex column item keeps its content height unless allowed to shrink.
		minH: 0,
		// The switches' and sliders' hidden inputs are absolutely placed. Held in here,
		// focusing one scrolls this body, not the panel with its header.
		position: 'relative',
		overflowY: 'auto',
		overscrollBehavior: 'contain',
		px: { base: 'md', sm: 'lg' },
		pb: 'lg'
	}),
	sectionLabel: css({ px: '2xs', pt: 'lg', pb: 'xs', textStyle: 'overline' }),
	card: css({ ...border, rounded: 'dialog', bg: 'scrapscache.surface', overflow: 'hidden' }),
	row: hstack({ gap: 'sm', minH: { base: '2.75rem', _touch: '3rem' }, px: 'md' }),
	rowRule: css({ borderTopWidth: 'hairline', borderColor: 'scrapscache.border' }),
	rowLabel: css({ ...flexFill, textStyle: 'body' })
};

/** Settings > Text and code: each section's card has a live preview over its controls. */
export const textSettingsStyles = {
	...settingsPageStyles,
	preview: css({ p: 'md', borderBottomWidth: 'hairline', borderColor: 'scrapscache.border' }),
	sampleNote: css({
		...column,
		gap: '3xs',
		maxW: '15rem',
		px: 'md',
		py: 'sm',
		...cardRadius,
		borderWidth: 'hairline',
		borderColor: 'scrapscache.borderFaint'
	}),
	sampleTitle: css({ textStyle: 'title', fontSize: noteTitleSize }),
	caption: css({ mt: 'sm', textStyle: 'caption' }),
	/** The code sample's block keeps the markdown styles' own margins out of the card. */
	sampleCode: css({ '& .markdown-code-block': { m: 0 } }),
	sampleMarkdown: css({ ...column, gap: '2xs', textStyle: 'body' }),
	swatchRow: css({ flexWrap: 'nowrap', py: '2xs' }),
	swatches: hstack({ gap: { base: '3xs', sm: '2xs' }, flexShrink: 0 }),
	swatchItem: css({
		w: { base: '2rem', sm: '2.25rem' },
		h: '2.75rem',
		...gridCenter,
		...clickable,
		rounded: 'pill',
		outline: 'none',
		transition: 'background-color 120ms ease',
		_motionReduce: { transition: 'none' },
		_hoverable: {
			bg: 'scrapscache.interactiveHover',
			'& > [data-swatch]': { transform: 'scale(1.08)' }
		},
		_active: {
			bg: 'scrapscache.interactiveActive',
			'& > [data-swatch]': { transform: 'scale(0.92)' }
		}
	}),
	swatch: css({
		...KEEP_COLORS,
		...square('1.375rem'),
		rounded: 'pill',
		position: 'relative',
		overflow: 'hidden',
		transition: 'transform 120ms ease, box-shadow 120ms ease',
		_motionReduce: { transition: 'none' },
		'[data-state=checked] > &': {
			boxShadow:
				'0 0 0 2px token(colors.scrapscache.surface), 0 0 0 4px token(colors.scrapscache.text)'
		}
	}),
	swatchColor: {
		none: css({
			borderWidth: 'control',
			borderColor: 'scrapscache.textMuted',
			_after: {
				content: '""',
				position: 'absolute',
				top: '50%',
				left: '50%',
				w: '100%',
				h: '1.5px',
				bg: 'scrapscache.textMuted',
				transform: 'translate(-50%, -50%) rotate(-45deg)'
			}
		}),
		amber: css({ bg: 'scrapscache.warning' }),
		blue: css({ bg: 'scrapscache.accent' }),
		green: css({ bg: 'scrapscache.success' }),
		rose: css({ bg: 'scrapscache.overdue' })
	},
	rowIcon: css({ ...iconSm, flexShrink: 0 }),
	value: css({ flexShrink: 0, textStyle: 'caption', fontVariantNumeric: 'tabular-nums' }),
	slider: hstack({ gap: 'sm', px: 'md', pb: 'md' }),
	smallA: css({ w: '1rem', flexShrink: 0, textAlign: 'center', textStyle: 'label', ...mutedText }),
	largeA: css({
		w: '1rem',
		flexShrink: 0,
		textAlign: 'center',
		fontSize: 'pageSection',
		lineHeight: '1',
		...mutedText
	}),
	// The control is the press area; the track inside it is the thin line.
	sliderControl: css({ ...flexFill, position: 'relative', ...rowCenter, h: '2rem', ...clickable }),
	track: css({
		...KEEP_COLORS,
		flex: '1',
		h: '0.25rem',
		rounded: 'pill',
		bg: 'scrapscache.border'
	}),
	range: css({ h: 'full', rounded: 'pill', bg: 'scrapscache.accent' }),
	/** A tick under the track at the default size. */
	marker: css({
		top: '0.5rem',
		// Zag centres the mark on its value.
		w: '0.125rem',
		h: '0.3125rem',
		rounded: 'knob',
		bg: 'scrapscache.textMuted'
	}),
	thumb: css({
		...KEEP_COLORS,
		...square('1.375rem'),
		rounded: 'pill',
		bg: 'scrapscache.knob',
		boxShadow: 'md',
		outline: 'none',
		...clickable,
		// The ring is for the keyboard: Zag's data-focus is set by a drag too.
		'&:focus-visible:not([data-pointer])': {
			boxShadow: '0 0 0 3px token(colors.scrapscache.focus)'
		}
	}),
	switchRoot: css({ w: 'full', ...clickable }),
	switchControl: css(SWITCH_CONTROL),
	switchThumb: css(SWITCH_THUMB)
};

/**
 * Settings > App icon in the iPhone app: the icon large over its three choices.
 * The segments are the settings menu's; the colours are swatches of the two notes.
 */
export const appIconStyles = {
	hero: css({ ...column, alignItems: 'center', gap: 'sm', pt: 'xl', pb: 'lg' }),
	/** Apple's home-screen corner, as the icons are drawn with. */
	art: css({ display: 'block', rounded: '22.37%' }),
	large: css({ ...square('8rem') }),
	/** Automatic's pair: light and dark side by side, the dark one overlapping. */
	pair: css({ ...rowCenter }),
	pairIcon: css({
		...square('6rem'),
		'& + &': { ml: '-1.5rem', boxShadow: '0 0 0 3px token(colors.scrapscache.bg)' }
	}),
	heroCaption: css({ textStyle: 'caption', textAlign: 'center' }),
	controlRow: hstack({ gap: 'sm', minH: { base: '3.25rem', _touch: '3.5rem' }, px: 'md' }),
	segment: hstack(MENU_SEGMENT),
	swatches: hstack({ gap: '3xs', flexShrink: 0 }),
	/** A 44 px target around the swatch it shows. */
	swatchItem: css({
		...square('2.75rem'),
		...gridCenter,
		...clickable,
		rounded: 'pill',
		outline: 'none',
		'&[data-focus-visible]': { boxShadow: 'inset 0 0 0 2px token(colors.scrapscache.focus)' },
		'&[data-disabled]': { opacity: 0.45, cursor: 'default', pointerEvents: 'none' }
	}),
	/** The back note's colour and the front's, split across the circle; set by the page. */
	swatch: css({
		...square('1.875rem'),
		rounded: 'pill',
		bg: 'linear-gradient(135deg, var(--icon-back) 50%, var(--icon-front) 50%)',
		boxShadow: '0 0 0 1px token(colors.scrapscache.border)',
		transitionProperty: 'box-shadow',
		transitionDuration: '120ms',
		'[data-state=checked] > &': {
			boxShadow:
				'0 0 0 2px token(colors.scrapscache.surface), 0 0 0 4px token(colors.scrapscache.accent)'
		}
	}),
	/** Apply, the width of the card above it. */
	apply: css({ w: 'full', mt: 'md' }),
	note: css({ px: '2xs', pt: 'sm', textStyle: 'caption' }),
	alert: css({ px: '2xs', pt: 'sm', textStyle: 'caption', color: 'scrapscache.warning' }),
	/** The settings menu's row shows the icon in place of a symbol. */
	menuIcon: css({ display: 'grid' }),
	menuArt: css({ ...iconSm, display: 'block', rounded: '22.37%' })
};

export const colorPaletteStyles = {
	swatch: css({
		...KEEP_COLORS,
		...square('2.5rem'),
		...cardRadius,
		borderWidth: 'strong',
		borderColor: 'scrapscache.borderSubtle',
		transition: 'transform 150ms ease',
		...interactive,
		_motionReduce: { transition: 'none' },
		sm: { _hoverable: { transform: 'scale(1.1)' } },
		_active: { transform: 'scale(0.95)' }
	}),
	checkmark: center({ h: 'full', w: 'full', fontSize: 'body', ...mutedText })
};

export const labelMenuStyles = {
	iconBox: css({
		...gridCenter,
		...square('1.75rem'),
		flexShrink: 0,
		...mutedText,
		'&[data-state=checked]': { color: 'scrapscache.accent' }
	}),
	icon: iconSmClass,
	label: flexTruncateClass,
	checkIndicator: css({ flexShrink: 0, color: 'scrapscache.accent' }),
	heading: css({
		...flexFill,
		textStyle: 'overline'
	}),
	searchWrap: css({ position: 'relative', mb: '2xs' }),
	searchIcon: css({
		pointerEvents: 'none',
		left: 'md',
		...absoluteCenterY,
		...iconSm,
		...mutedText
	}),
	searchInput: css({ w: 'full', pl: '2.25rem', _placeholder: mutedText }),
	empty: css({ px: 'md', py: 'lg', textAlign: 'center', textStyle: 'caption' })
};

export const datePickerStyles = {
	// Grows with a parent that gives it room (the Reminders calendar beside the list),
	// the month's rows sharing the height; elsewhere it keeps its own size.
	panel: flex({
		flex: '1',
		minH: '16.25rem',
		direction: 'column',
		'& [data-part="view"]:not([hidden])': { ...column, flex: '1' },
		'& .calendar-table-fill [data-part="table-body"]': { h: '100%' },
		'& .calendar-table-fill [data-part="table-row"]': { h: 'calc(15rem / 3)' },
		'& .calendar-table-fill [data-part="table-cell"]': { h: 'inherit', verticalAlign: 'middle' }
	}),
	viewControl: hstack({ mb: 'sm', h: '2.25rem', justify: 'space-between' }),
	viewButton: css({
		...cardRadius,
		px: 'sm',
		py: '2xs',
		textStyle: 'bodyStrong',
		...clickable,
		transition: 'background-color 150ms ease, border-color 150ms ease, color 150ms ease',
		...subtleHover
	}),
	table: css({ flex: '1', w: 'full', tableLayout: 'fixed', h: '15rem' }),
	weekHeader: css({ h: '1.5rem', textAlign: 'center', textStyle: 'captionStrong' }),
	weekRow: css({ textAlign: 'center' }),
	dayCell: css({
		position: 'relative',
		'&:has([data-in-range])': {
			_before: {
				content: '""',
				...absoluteCenterY,
				left: 0,
				right: 0,
				h: '2rem',
				bg: 'scrapscache.accent/18'
			}
		},
		'&:has([data-range-start])': { _before: { left: '50%' } },
		'&:has([data-range-end])': { _before: { right: '50%' } }
	})
};

const datePickerGridBase = {
	position: 'relative',
	zIndex: 1,
	mx: 'auto',
	...flexCenter,
	textStyle: 'bodyStrong',
	...clickable,
	transition: 'background-color 150ms ease, border-color 150ms ease, color 150ms ease',
	// A picked day keeps its accent under the pointer: its number is drawn for it.
	'&:not([data-selected]):not([data-range-start]):not([data-range-end])': {
		_hoverable: { bg: 'scrapscache.interactiveHover' }
	},
	_selected: {
		...KEEP_COLORS,
		bg: 'scrapscache.accent',
		color: 'scrapscache.accentForeground',
		fontWeight: 'heading'
	},
	'&[data-today]:not([data-selected])': {
		borderWidth: 'hairline',
		borderColor: 'scrapscache.textMuted'
	}
} as const;
export const datePickerGridBtn = {
	day: css({
		...datePickerGridBase,
		...square('2.25rem'),
		rounded: 'pill',
		'&[data-in-range]:not([data-range-start]):not([data-range-end])': {
			bg: 'transparent',
			color: 'scrapscache.text',
			fontWeight: 'body'
		},
		'&[data-focus]:not([data-selected]):not([data-in-range])': { bg: 'transparent !important' },
		'&[data-selected] .reminder-dot, &[data-range-start] .reminder-dot, &[data-range-end] .reminder-dot':
			{
				bg: 'scrapscache.accentForeground !important'
			},
		'&[data-outside-range]': { opacity: 0.3, pointerEvents: 'none' }
	}),
	month: css({ ...datePickerGridBase, h: '2.25rem', w: '3.5rem', ...cardRadius })
};

const syncRowBase = {
	gap: 'md',
	w: 'full',
	...controlRadius,
	...subtleHover,
	_disabled: { opacity: 0.55 }
} as const;

export const syncStyles = {
	waitingLayout: vstack({ gap: { base: 'md', sm: 'xl' }, alignItems: 'stretch' }),
	manageRow: hstack({
		...syncRowBase,
		py: 'list',
		px: 'sm',
		textAlign: 'left',
		'& small': { display: 'block', mt: '3xs', textStyle: 'caption' }
	}),
	/** Amber: an action that overwrites the cloud copy, but deletes nothing here. */
	manageRowCaution: css({ color: 'scrapscache.warning' }),
	pairingInput: css({
		w: 'full',
		...controlRadius,
		textAlign: 'center',
		fontSize: 'heading',
		fontWeight: 'strong',
		letterSpacing: 'status'
	}),
	qrCode: css({
		w: { base: '10rem', sm: '220px' },
		aspectRatio: '1',
		...cardRadius,
		bg: 'scrapscache.qrSurface',
		p: 'sm'
	}),
	qrScanner: css({
		w: 'full',
		aspectRatio: '1 / 1',
		objectFit: 'cover',
		...cardRadius,
		...border,
		bg: 'scrapscache.bg'
	}),
	/** The one-time code, a button that copies it. */
	pairingCode: css({
		display: 'flex',
		flexDirection: 'column',
		alignItems: 'center',
		gap: '2xs',
		w: 'full',
		rounded: 'dialog',
		...border,
		bg: 'scrapscache.bg',
		color: 'scrapscache.text',
		px: 'sm',
		minW: 0,
		py: { base: 'md', sm: 'xl' },
		...interactive,
		outline: 'none',
		transitionProperty: 'background-color, border-color, box-shadow',
		transitionDuration: '120ms',
		transitionTimingFunction: 'ease',
		_hoverable: { bg: 'scrapscache.interactiveHover' },
		_active: { bg: 'scrapscache.interactiveActive' },
		_focusVisible: { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' },
		'&[data-copied]': { borderColor: 'scrapscache.success' }
	}),
	// One gap on both sides of every dot: between a group and its dot, and between
	// the dot and the next group. The size is set here so the dot scales with it.
	pairingGroups: hstack({
		justify: 'center',
		gap: { base: 'xs', sm: 'sm' },
		flexWrap: 'wrap',
		minW: 0,
		fontFamily: 'mono',
		fontSize: { base: 'subtitle', sm: 'pairing' },
		fontWeight: 'heading',
		letterSpacing: 'status'
	}),
	pairingGroup: hstack({
		gap: { base: 'xs', sm: 'sm' },
		whiteSpace: 'nowrap',
		flexShrink: 0
	}),
	// Drawn at the middle of the letters, where a "·" would sit on their baseline.
	pairingSeparator: css({
		w: '0.25em',
		h: '0.25em',
		rounded: 'full',
		bg: 'scrapscache.textMuted',
		flexShrink: 0
	}),
	pairingCopyHint: css({
		textStyle: 'caption',
		'[data-copied] &': { color: 'scrapscache.success' }
	}),
	copySuccess: css({
		borderColor: 'scrapscache.success',
		bg: 'scrapscache.success',
		color: 'scrapscache.successForeground'
	}),
	timerText: css({ fontVariantNumeric: 'tabular-nums' }),
	fullButton: css({ w: 'full' }),
	/** Text-styled navigation button (Back / Cancel). Same feedback contract as
	 * every other button, at text weight, so busy state still reads. */
	linkAction: css({
		w: 'full',
		touchAction: 'manipulation',
		cursor: 'pointer',
		textAlign: 'center',
		rounded: 'control',
		py: '2xs',
		transition: 'color 120ms ease, background-color 120ms ease, opacity 120ms ease',
		_hoverable: { bg: 'scrapscache.interactiveHover', color: 'scrapscache.text' },
		_active: { opacity: 0.7 },
		_disabled: { opacity: 0.5, cursor: 'not-allowed' }
	}),
	growButton: css({ flex: '1', minW: 0, px: { base: 'xs', sm: 'lg' } }),
	buttonLabel: css({
		minW: 0,
		// Centre on cap height and baseline so the label lines up with its icon on every platform font.
		textBox: 'trim-both cap alphabetic',
		// Room for descenders inside the ellipsis clip; symmetric so the centring holds.
		py: '2xs',
		whiteSpace: 'nowrap',
		overflow: 'hidden',
		textOverflow: 'ellipsis'
	}),
	/** A label that may take a second line rather than an ellipsis, so the phrase stays on screen. */
	buttonLabelWrap: css({ minW: 0, whiteSpace: 'normal', textAlign: 'center' }),
	pressableButton: css({ _active: { transform: 'scale(0.96)' } }),
	filledSecondaryButton: css({
		bg: 'scrapscache.controlSubtle',
		borderColor: 'transparent',
		_hoverable: { bg: 'scrapscache.controlSubtleHover' }
	}),
	spinner: css({ animation: 'spin' }),
	bodySpacing: css({ mt: '2xs' })
};

export const reminderPickerStyles = {
	ellipsis: flexTruncateClass,
	/** The typed time and what it was read as, above the status. */
	phrase: css({ mb: 'sm' }),
	phraseField: css({ position: 'relative' }),
	phraseInput: css({ w: 'full', pr: '2.5rem' }),
	phraseClear: css({ ...absoluteCenterY, right: '2xs', ...mutedText }),
	/** One row, there before anything is typed: the dialog is centred and must not move with it. */
	phraseResult: css({ mt: 'xs', h: '1rem' }),
	phraseRead: hstack({ gap: 'xs', textStyle: 'caption' }),
	phraseUnread: hstack({ gap: 'xs', textStyle: 'caption', color: 'scrapscache.warning' }),
	phraseReadIcon: css({ ...iconXs, flexShrink: 0, color: 'scrapscache.success' }),
	phraseUnreadIcon: css({ ...iconXs, flexShrink: 0 }),
	phraseText: css({ ...truncateText, minW: 0 }),
	/** The words read give way before the time read from them. */
	phraseFrom: css({ ...truncateText, ...mutedText, minW: 0, flexShrink: 9999 }),
	/** The small capitals over each group of controls. */
	sectionHeading: css({
		mb: 'md',
		fontSize: 'label',
		fontWeight: 'interactive',
		textTransform: 'uppercase',
		letterSpacing: 'status',
		color: 'scrapscache.textMuted'
	}),
	schedule: css({ borderTopWidth: 'hairline', borderColor: 'scrapscache.border', pt: 'lg' }),
	/** The calendar lies over the wheels and the repeat, in the same grid cell. */
	scheduleStack: css({ display: 'grid' }),
	scheduleLayer: css({ gridArea: '1 / 1', minW: 0 }),
	scheduleCovered: css({ visibility: 'hidden' }),
	calendar: css({ alignSelf: 'start', overflow: 'hidden', mb: 'md' }),
	section: css({
		my: 'lg',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		pt: 'lg'
	}),
	statusGlyph: css({ w: '1rem', h: '1rem', flexShrink: 0, alignSelf: 'flex-start', mt: '3xs' }),
	/** What will happen; a repeat's words run to a second line rather than being cut. */
	statusText: css({ minW: 0, flex: '1' }),
	repeatTrigger: css({ w: 'full', justifyContent: 'flex-start', gap: 'sm', textAlign: 'left' }),
	/** Over the wheels, which sit above the panel. */
	repeatPositioner: css({ zIndex: 30 }),
	repeatGlyph: css({ w: '1rem', h: '1rem', flexShrink: 0 }),
	repeatMenu: css({ maxH: 'min(60vh, 24rem)', overflowY: 'auto', py: '2xs' }),
	repeatItem: css({ gap: 'sm' }),
	/** Room for the tick on every row, so the choices line up. */
	repeatTick: css({ w: '14px', flexShrink: 0 }),
	/** Custom repeat: how many of which unit, and on which days of the week. */
	custom: css({ display: 'flex', flexDirection: 'column', gap: 'sm', mt: 'md' }),
	every: hstack({ gap: 'sm', textStyle: 'body' }),
	everyInput: css({ w: '4.5rem' }),
	units: css({ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '2xs' }),
	weekdays: css({ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: '2xs' }),
	option: css({
		...rowCenter,
		justifyContent: 'center',
		minW: 0,
		h: '2rem',
		px: 'xs',
		rounded: 'pill',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		color: 'scrapscache.text',
		textStyle: 'label',
		whiteSpace: 'nowrap',
		cursor: 'pointer',
		transition: 'background-color 120ms ease, border-color 120ms ease, color 120ms ease',
		_hoverable: { bg: 'scrapscache.interactiveHover' },
		_focusVisible: { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' },
		_touch: { h: '2.75rem' },
		'&[aria-pressed=true]': {
			bg: 'scrapscache.accentSubtle',
			borderColor: 'scrapscache.accent',
			color: 'scrapscache.accent'
		}
	}),
	wheelDeck: css({ rounded: 'dialog', bg: 'scrapscache.surfaceSubtle', px: 'sm', py: '2xs' }),
	timeWheel: css({ w: '4rem' }),
	colon: center({ w: '0.75rem', flexShrink: 0, textStyle: 'display', color: 'scrapscache.text' }),
	/** An action inside the status copy, drawn as a link. */
	syncLink: css({
		color: 'inherit',
		fontWeight: 'interactive',
		textDecoration: 'underline',
		textUnderlineOffset: '2px',
		cursor: 'pointer',
		_hoverable: { color: 'scrapscache.text' }
	})
};

export const wheelPickerStyles = {
	band: css({
		pointerEvents: 'none',
		...absoluteCenterY,
		insetX: 0,
		zIndex: 0,
		h: '2.25rem',
		...cardRadius,
		bg: 'scrapscache.bg'
	}),
	viewport: css({
		position: 'absolute',
		inset: 0,
		zIndex: 10,
		overflow: 'hidden',
		outline: 'none',
		touchAction: 'none',
		userSelect: 'none',
		WebkitUserSelect: 'none',
		WebkitMaskImage:
			'linear-gradient(to bottom, transparent 0%, #000 28%, #000 72%, transparent 100%)',
		maskImage: 'linear-gradient(to bottom, transparent 0%, #000 28%, #000 72%, transparent 100%)'
	}),
	track: css({ willChange: 'transform' })
};

const hazeGroupBase = {
	display: 'flex',
	alignItems: 'center',
	filter: 'drop-shadow(0 4px 3px rgb(0 0 0 / 0.07))'
};
export const noteCardHazeGroup = {
	compact: css({ ...hazeGroupBase, justifyContent: 'center', gap: 'xs' })
};

/** The "…" and its inset, so what stands in a card's top row never runs under it. */
const TOP_ROOM = 'calc(2rem + 2 * token(spacing.xs))';

/** The "…" on every card and the labelled menu it opens. */
export const noteActionsStyles = {
	// Over the open control (16) and the hidden-preview overlay (20), so it is always reachable.
	// Out of the way until the card is hovered or focused, or its menu is open. A touch
	// screen has no hover to reveal it, so there it always shows.
	trigger: css({
		position: 'absolute',
		top: 'xs',
		right: 'xs',
		zIndex: 21,
		bg: 'scrapscache.surface',
		boxShadow: 'sm',
		...mutedText,
		opacity: 0,
		transition: 'opacity 120ms ease, color 120ms ease',
		_hoverable: { color: 'scrapscache.text' },
		_groupHover: { opacity: 1 },
		// Keyboard focus anywhere on the card, not the focus a click leaves behind.
		'.group:has(:focus-visible) &': { opacity: 1 },
		_focusVisible: { opacity: 1 },
		'&[data-state=open]': { opacity: 1 },
		_touch: { opacity: 1 }
	}),
	topRoom: css({ pr: TOP_ROOM }),
	/** Float the button's corner box out of a top-row paragraph so only the line beside "…" yields. */
	topRoomParagraph: css({
		display: 'flow-root',
		_before: {
			content: '""',
			float: 'right',
			w: '2rem',
			h: '1.5em'
		}
	}),
	/** Same clearance for a top-row surface block (code or table) whose own border would sit under "…". */
	topRoomBlock: css({
		mr: TOP_ROOM,
		// The markdown styles pin these blocks to the note's full width, margin or not.
		'&&&': {
			w: `calc(100% - ${TOP_ROOM})`,
			minW: `calc(100% - ${TOP_ROOM})`,
			maxW: `calc(100% - ${TOP_ROOM})`
		}
	}),
	/** The positioner's frame: the app, with hits passing through to it (see the markup). */
	portal: css({ position: 'absolute', inset: 0, zIndex: 30 }),
	positioner: css({ zIndex: 30, pointerEvents: 'auto' }),
	// Zag puts the room under the trigger in --available-height; a short phone and a
	// long board's Move to list must scroll within it rather than run off the screen.
	// Its row of swatches is wider than a narrow frame (a small phone, iPhone Duo
	// folded beside its column): the menu stops at the frame and the row wraps.
	menu: css(ACTION_MENU_BOX),
	item: css({ gap: 'sm' }),
	check: css({ flexShrink: 0, ...iconSm }),
	danger: css({ color: 'scrapscache.danger', _hoverable: { bg: 'scrapscache.dangerSubtle' } }),
	separator: css(MENU_SEPARATOR),
	colorGroup: css(COLOR_SWATCH_GROUP),
	colorLabel: css({ textStyle: 'overline', ...mutedText, mb: '2xs' })
};

/**
 * A masonry card's slot. The top-left room lets a card's select check hang over its
 * corner: a slot skipped offscreen (content-visibility) clips paint to its own box,
 * so the room is padding inside it, taken back by an equal negative margin. Only
 * the card takes pointer events, never the room.
 */
export const masonryItem = css({
	mt: '-0.75rem',
	ml: '-0.75rem',
	pt: '0.75rem',
	pl: '0.75rem',
	pointerEvents: 'none',
	'& > *': { pointerEvents: 'auto' }
});

/**
 * Picking cards for one action on all of them: the check at a card's top-left,
 * shown while a selection is open (and when it has keyboard focus); the selected
 * card's outline; and the top bar as the action bar. The check is an overlay, like
 * the "…" at the other corner: it never moves the card's content.
 */
export const noteSelectStyles = {
	/** The card and its check: the check hangs over the corner, outside the card's clipping. */
	cardWrap: css({ position: 'relative' }),
	check: css({
		position: 'absolute',
		// Centred near the card's corner, so it covers neither the title nor a reminder strip.
		top: '-0.625rem',
		left: '-0.625rem',
		zIndex: 22,
		...gridCenter,
		w: '1.5rem',
		h: '1.5rem',
		rounded: 'full',
		borderWidth: 'strong',
		borderColor: 'scrapscache.textMuted',
		bg: 'scrapscache.surface',
		boxShadow: 'sm',
		color: 'scrapscache.accentForeground',
		cursor: 'pointer',
		outline: 'none',
		opacity: 0,
		pointerEvents: 'none',
		transition: 'opacity 120ms ease, background-color 120ms ease, border-color 120ms ease',
		// Hidden at rest, hover included: a selection starts from the card's "…" menu,
		// and the check then shows on every card until the selection is let go.
		_focusVisible: {
			opacity: 1,
			pointerEvents: 'auto',
			boxShadow: '0 0 0 2px token(colors.scrapscache.focus)'
		},
		_touch: { w: '1.75rem', h: '1.75rem', top: '-0.75rem', left: '-0.75rem' },
		'&[aria-checked="true"], &[data-selecting]': { opacity: 1, pointerEvents: 'auto' },
		'&[aria-checked="true"]': { bg: 'scrapscache.accent', borderColor: 'scrapscache.accent' }
	}),
	selected: css({
		boxShadow: '0 0 0 2px token(colors.scrapscache.accent)',
		borderColor: 'scrapscache.accent'
	}),
	bar: css({
		...rowCenter,
		gap: 'xs',
		minW: 0,
		flex: '1',
		containerType: 'inline-size',
		// The buttons grow with App text. Seven of them stop at the width there is, less
		// 4rem for the gaps and the number, or Move to trash leaves the screen.
		'& .scrapscache-icon-btn': {
			w: {
				base: 'min(2rem, calc((100cqw - 4rem) / 7))',
				sm: 'min(2.5rem, calc((100cqw - 4rem) / 7))'
			}
		}
	}),
	count: css({
		textStyle: 'bodyStrong',
		minW: 0,
		...truncateText,
		flex: '1',
		containerType: 'inline-size'
	}),
	/** Beside six actions on a small phone only the number fits; it is still read out in full. */
	countWord: css({ '@container (max-width: 6em)': { srOnly: true } }),
	countAsked: css({ visibility: 'hidden' }),
	actions: css({ ...rowCenter, gap: '2xs', minW: 0 }),
	menu: choiceMenu,
	item: css({ gap: 'sm' }),
	/** Holds the check's place where it is off, so the names line up and stay put. */
	indicator: css({ ...square('0.875rem'), flexShrink: 0 }),
	swatch: css({
		...KEEP_COLORS,
		w: '1rem',
		h: '1rem',
		rounded: 'full',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.borderSubtle',
		flexShrink: 0
	}),
	/** The question takes a second line before either answer leaves the screen. */
	confirm: css({
		...rowCenter,
		gap: 'xs',
		minW: 0,
		textStyle: 'caption',
		'& > *': { flexShrink: 0 }
	})
};

/**
 * A card's keyboard and assistive-technology control: a real button laid over the
 * whole card, beside (never around) its quick actions. Pointer presses pass through
 * it to the card, which owns swipes, drags and click-anywhere-to-open; the button
 * only takes focus and carries the name. It draws no focus ring.
 */
export const cardOpenControl = css({
	position: 'absolute',
	inset: 0,
	// Over the meta row (15), under the quick-action haze (20).
	zIndex: 16,
	rounded: 'inherit',
	pointerEvents: 'none',
	outline: 'none'
});

const attachmentPreviewPanel = {
	zIndex: 12,
	...column,
	minH: '6rem',
	maxH: '20rem',
	pt: 'lg',
	roundedTop: 'card',
	borderWidth: 'hairline',
	borderBottomWidth: 0,
	borderColor: 'scrapscache.borderSubtle',
	boxShadow: 'previewCard'
} as const;

const editorFrameNarrow = '@container editor-frame (max-width: 767px)';
const editorFrameShort = '@container editor-frame (max-height: 360px)';
const editorFrameShortWide = '@container editor-frame (min-width: 768px) and (max-height: 360px)';
const compactTouchKeyboard = <T extends Record<string, unknown>>(styles: T) => ({
	[editorFrameNarrow]: { 'html.keyboard-open &': styles },
	[editorFrameShort]: { 'html.keyboard-open &': styles }
});

export const noteEditorStyles = {
	// Covers the whole app frame, top bar and sidebar included (see .app-canvas in
	// app.css), and dims it, since nothing behind an open note responds.
	overlay: css({
		position: 'fixed',
		inset: 0,
		zIndex: 50,
		bg: 'scrapscache.backdropSoft',
		containerType: 'size',
		containerName: 'editor-frame',
		animation: 'fadeIn 180ms ease-out',
		// The composer's text stays on screen as its sheet becomes the note.
		'&[data-handed-over]': {
			animation: 'shadeIn 180ms ease-out',
			'& [role=dialog][aria-label="Note editor"]': { animation: 'none' }
		},
		_motionReduce: { animation: 'none!' }
	}),
	// The header's last place: the done check while the keyboard is up, the expand toggle otherwise.
	whileTyping: css({ display: 'none', 'html.keyboard-open &': { display: 'inline-flex' } }),
	unlessTyping: css({ 'html.keyboard-open &': { display: 'none' } }),
	sheetWrap: cva({
		base: {
			position: 'absolute',
			inset: 0,
			display: 'flex',
			alignItems: 'flex-start',
			// Centered only when tall as well as wide. A foldable or tablet in landscape
			// is wide but short, and centering the card there leaves a band above the note.
			'@media (min-width: 768px) and (min-height: 45.0625rem)': { alignItems: 'center' },
			justifyContent: 'center'
		},
		variants: {
			expanded: {
				true: {},
				// The note's scrim dims the top bar, but the sheet starts below it, where
				// the canvas begins, so the search bar stays in sight above the note.
				false: {
					px: { base: 'sm', sm: 'md', md: 'lg' },
					pt: 'var(--app-topbar-height)',
					// With the keyboard up every line above the keys counts (as for the
					// bottom, --app-sheet-pad-bottom), and the search bar can't be used anyway.
					'html.keyboard-open &': { pt: 'sm' },
					pb: 'var(--app-sheet-pad-bottom)',
					'@media (min-width: 768px) and (max-height: 45rem)': { pb: 'sm' },
					// Narrow touch frames (≤767 px) fill the frame while typing; wider
					// short frames (tablets in landscape) stay centred and card-wide.
					_touch: {
						[editorFrameNarrow]: {
							'html.keyboard-open &': { px: 0, pt: 0, pb: 0 }
						},
						[editorFrameShortWide]: {
							'html.keyboard-open &': { pt: '2xs', pb: 0, alignItems: 'flex-start' }
						}
					}
				}
			}
		},
		defaultVariants: { expanded: false }
	}),
	sheetBox: cva({
		base: { position: 'relative', maxH: 'full', minH: 0, w: 'full' },
		variants: {
			expanded: {
				true: { h: 'full', maxW: 'none' },
				// Short viewports take the full height: landscape phones, and a foldable
				// or tablet that is wider than md but shorter than the 32rem card floor.
				false: {
					h: 'full',
					'@media (min-width: 768px) and (min-height: 45.0625rem)': { h: 'max(72%, 32rem)' },
					maxW: '2xl',
					rounded: 'sheet',
					boxShadow: 'noteSheet',
					_touch: {
						[editorFrameNarrow]: {
							'html.keyboard-open &': {
								h: 'full',
								maxW: 'none',
								rounded: 0,
								boxShadow: 'none'
							}
						},
						[editorFrameShortWide]: {
							'html.keyboard-open &': { h: 'full', roundedBottom: 0 }
						}
					}
				}
			}
		},
		defaultVariants: { expanded: false }
	}),
	dialogSurface: css({
		position: 'relative',
		...column,
		...fullSize,
		overflow: 'visible',
		rounded: 'inherit',
		// The sheet receives initial focus without outlining the entire surface.
		outline: 'none',
		animation: 'swapIn 200ms cubic-bezier(0.16, 1, 0.3, 1)',
		_motionReduce: { animation: 'none' }
	}),
	header: hstack({
		position: 'relative',
		zIndex: 13,
		flexShrink: 0,
		gap: 'sm',
		borderBottomWidth: 'hairline',
		borderColor: 'scrapscache.borderFaint',
		px: 'sm',
		py: 'sm',
		_touch: {
			// Cap horizontal touchHit expansion to half the 4px gap between sibling buttons
			// so neighbouring controls never overlap; vertical hit area stays 44px.
			'& .scrapscache-icon-btn::before': {
				insetInline: 'max(-2px, min(0px, calc((100% - 44px) / 2)))'
			},
			...compactTouchKeyboard({
				py: '3xs',
				'& .scrapscache-icon-btn': { h: '1.75rem' }
			}),
			// A phone on its side can leave a line or two above the keys. The header would
			// take them all and cover the line being typed.
			'@container editor-frame (max-height: 120px)': {
				'html.keyboard-open &': { display: 'none' }
			}
		}
	}),
	/** Base of every editor footer variant; justify/gap stay with the hstack call. */
	footer: css({
		position: 'relative',
		px: { base: 'xs', sm: 'md' },
		py: 'sm',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.borderFaint',
		// The buttons grow with App text. On a narrow phone seven of them stop at the
		// width there is, less 4rem of gaps and padding, or Delete leaves the screen.
		'@container editor-frame (max-width: 639px)': {
			'& .scrapscache-icon-btn': { w: 'min(2rem, calc((100cqw - 4rem) / 7))' }
		},
		_touch: {
			// Cap horizontal touchHit expansion to half the 6px gap so adjacent actions
			// (such as Archive and Delete) never overlap; vertical hit area stays 44px.
			'& .scrapscache-icon-btn::before': {
				insetInline: 'max(-3px, min(0px, calc((100% - 44px) / 2)))'
			},
			...compactTouchKeyboard({
				py: '3xs',
				'& .scrapscache-icon-btn': { h: '1.75rem' }
			}),
			// When the visible frame above the keyboard is very short (e.g. phone landscape),
			// hide the footer while typing so the text gets the room; header ✓ stays visible.
			'@container editor-frame (max-height: 260px)': {
				'html.keyboard-open &': { display: 'none' }
			}
		}
	}),
	attachError: css({
		...rowCenter,
		justifyContent: 'space-between',
		gap: 'xs',
		px: 'md',
		pb: '2xs',
		color: 'scrapscache.overdue'
	}),
	attachErrorText: css({
		...flexFill,
		textStyle: 'label'
	}),
	// Holds the preview card and its toggle. Collapsed it has no height, so the
	// toggle sits on the footer hairline; expanded it sits at height 0 so the
	// card draws over the note body instead of expanding or reflowing the note.
	// Sits over the note, above the footer it opens from.
	shareMenuPositioner: css({ zIndex: 30 }),
	// The panel takes focus on open without outlining the entire surface.
	shareMenu: css({ minW: '11rem', overflow: 'hidden', py: '2xs', outline: 'none' }),
	previewDock: css({
		position: 'relative',
		flexShrink: 0,
		h: 0,
		_touch: {
			'@container editor-frame (max-height: 260px)': {
				'html.keyboard-open &': { display: 'none' }
			}
		}
	}),
	previewDockFill: css({ position: 'relative', ...column, ...flexPane }),
	// A card rising out of the footer: open at the bottom so it reads as one
	// piece with the footer line, with room at the top for the toggle.
	// Absolutely positioned to draw over the note body without expanding or
	// reflowing the note editor.
	previewPanel: css({
		...attachmentPreviewPanel,
		minH: 0,
		maxH: 'min(20rem, calc(100cqh - 8rem))',
		position: 'absolute',
		bottom: 0,
		left: 'sm',
		right: 'sm'
	}),
	previewPanelBody: css({
		...column,
		...flexPane,
		overflowY: 'auto',
		overscrollBehavior: 'contain'
	}),
	// The composer grows around previews; an overlay would cover its title and body.
	previewDockInline: css({ position: 'relative', flexShrink: 0, mt: 'sm' }),
	previewPanelInline: css({ ...attachmentPreviewPanel, position: 'relative', mx: 'sm' }),
	previewPanelFill: css({ ...column, ...flexPane }),
	previewResizeHandle: css({
		position: 'absolute',
		top: '-6px',
		left: 0,
		right: 0,
		h: '12px',
		cursor: 'ns-resize',
		zIndex: 1,
		touchAction: 'none',
		userSelect: 'none'
	}),
	// The tooltip trigger wraps the toggle in an in-flow span; park that span on
	// the dock's or card's top edge so it moves with the card.
	previewToggleAnchor: css({
		position: 'absolute',
		top: 0,
		left: '50%',
		transform: 'translate(-50%, -50%)',
		zIndex: 2
	}),
	// Straddles the footer hairline so it reads as part of the line. The note
	// surface color comes from noteSurface() on the element; keep bg unset here.
	previewToggle: css({
		position: 'relative',
		...flexCenter,
		gap: '3xs',
		h: '1.5rem',
		px: 'xs',
		rounded: 'pill',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.borderFaint',
		color: 'scrapscache.textMuted',
		userSelect: 'none',
		...interactive,
		// Expand upward more than downward on touch to reach a 44px target without
		// encroaching on the footer buttons below the hairline.
		_touch: {
			_before: {
				content: '""',
				position: 'absolute',
				top: '-14px',
				bottom: '-6px',
				left: 'min(0px, calc((100% - 44px) / 2))',
				right: 'min(0px, calc((100% - 44px) / 2))'
			}
		},
		// Tint via background-image so the opaque noteSurface background-color
		// stays underneath; a bg on hover would swap it for translucent white
		// and let the footer hairline show through the pill.
		_hoverable: {
			backgroundImage:
				'linear-gradient(var(--colors-scrapscache-interactive-hover), var(--colors-scrapscache-interactive-hover))'
		},
		_active: { transform: 'scale(0.95)' }
	}),
	previewToggleCount: css({
		display: 'inline-flex',
		alignItems: 'center',
		gap: '3xs',
		fontSize: 'caption',
		fontWeight: 'interactive',
		fontVariantNumeric: 'tabular-nums'
	}),
	// A column so the note body can grow to the bottom of the sheet. Taps under the
	// last line then land in the editor instead of on the empty scroller.
	scroller: css({
		...flexPane,
		display: 'flex',
		flexDirection: 'column',
		touchAction: 'pan-y pinch-zoom',
		overflowY: 'auto',
		overflowX: 'hidden',
		overscrollBehavior: 'contain',
		px: '2xl',
		pt: 'lg',
		pb: 'md',
		// Expanded full-page notes centre a comfortable reading column on wide viewports
		// while header and footer stay full width; phones stay unchanged at 2xl padding.
		'html.editor-expanded &': {
			px: 'max(token(spacing.2xl), calc((100% - 46rem) / 2))'
		},
		_touch: {
			...compactTouchKeyboard({ pt: 'sm' }),
			// Keep the text's left edge steady when the 8px side gutters drop on narrow phones.
			'@container editor-frame (max-width: 639px)': {
				'html.keyboard-open:not(.editor-expanded) &': { px: '3xl' }
			}
		}
	}),
	// Clears the bar over the end of the text; the dialog puts it over the scroller's own padding.
	scrollerPreview: css({ '[role="dialog"] &': { pb: '5rem' } }),
	// Room for the history rail, kept from the first frame: the rail comes with the
	// relay's answer, and the text must not re-wrap when it does.
	scrollerWithHistory: css({
		'[role="dialog"] &': {
			pr: '2.25rem',
			_touch: { pr: '2.75rem' }
		},
		// The extra attribute puts this over the scroller's own padding while typing on a phone.
		'html.keyboard-open [role="dialog"][aria-modal="true"] &': {
			_touch: { pr: '2.75rem' }
		},
		'html.editor-expanded [role="dialog"] &': {
			pr: 'max(2.25rem, calc((100% - 46rem) / 2))',
			_touch: { pr: 'max(2.75rem, calc((100% - 46rem) / 2))' }
		}
	}),
	historyPreviewTitle: css({
		mb: 'md',
		w: 'full',
		textStyle: 'editorTitle',
		fontSize: openNoteTitleSize,
		overflowWrap: 'anywhere'
	}),
	historyPreviewContent: css({
		animation: 'fadeIn 180ms ease-out',
		_motionReduce: { animation: 'none' }
	}),
	historyPreviewMedia: css({ display: 'flex', flexWrap: 'wrap', gap: 'sm', mt: 'lg' }),
	historyPreviewImage: css({ maxW: '100%', maxH: '22rem', rounded: 'sm', objectFit: 'contain' }),
	historyPreviewAttachment: css({ textStyle: 'caption', color: 'scrapscache.textMuted' }),
	historyPreviewMissing: css({ mt: 'md', textStyle: 'caption' }),
	scrollerFill: css({ flex: 'initial' }),
	title: css({
		...growingTitleField,
		px: 0,
		py: 0,
		mb: 'sm',
		textStyle: 'editorTitle',
		fontSize: openNoteTitleSize,
		_placeholder: mutedText,
		transition: 'none',
		_touch: {
			...compactTouchKeyboard({ mb: 'xs' })
		}
	}),
	subDialogBackdrop: css({ bg: 'scrapscache.backdropSoft', backdropFilter: 'none', zIndex: 60 }),
	/**
	 * Over the open note: the reminder, colour and label pickers. Like the pickers over
	 * the feed, it scrolls from the picker's top when the window is shorter than the
	 * picker (a phone on its side, a short iPad window); auto margins centre it while it fits.
	 */
	subDialogPositioner: css({
		position: 'fixed',
		inset: 0,
		zIndex: 61,
		display: 'flex',
		justifyContent: 'center',
		overflowY: 'auto',
		overscrollBehavior: 'contain',
		p: 'lg',
		'& > *': { my: 'auto' }
	}),
	popupContent: css({ outline: 'none' }),
	rawScroller: css({ touchAction: 'pan-x pan-y pinch-zoom' }),
	// The reminder gives way before any button does: a shrink factor far above theirs, on
	// it and on the group it stands in. The buttons only shrink once it has nothing left.
	reminderGroup: hstack({ minW: 0, gap: '2xs', flexShrink: 999 }),
	reminderButton: css({
		minW: 0,
		flexShrink: 999,
		'& svg': { flexShrink: 0 },
		// Large text on a small phone leaves the chip no room for a word; the lit bell stays.
		'@container editor-frame (max-width: 18rem)': { display: 'none' }
	}),
	/** Quiet created/edited/deleted line under the note title. */
	meta: css({
		display: 'block',
		flexShrink: 0,
		mb: 'sm',
		textStyle: 'caption',
		...mutedText,
		...truncateText,
		_touch: {
			...compactTouchKeyboard({ display: 'none' })
		}
	})
};

export const noteEditorReminderTone = {
	overdue: css({ color: 'scrapscache.overdue' }),
	active: css({ color: 'scrapscache.accent' })
} as const;

export const sidebarRow = cva({
	variants: {
		navigation: { true: { w: 'full', textAlign: 'left', textStyle: 'button', ...clickable } },
		active: {
			true: {
				fontWeight: 'heading',
				bg: 'scrapscache.navigationActive',
				color: 'scrapscache.navigationActiveText'
			},
			false: { fontWeight: 'interactive', color: 'scrapscache.textMuted' }
		},
		wide: { true: { pr: 'lg' } },
		editing: { true: { bg: 'scrapscache.interactiveHover' } },
		swiped: { true: {} }
	},
	// A row drawn back over its actions reads as a solid block being moved.
	// An active row already carries one, so it keeps its own colour.
	compoundVariants: [{ active: false, swiped: true, css: { bg: 'scrapscache.interactiveHover' } }]
});

export const sidebarIcon = cva({
	base: { ...gridCenter, ...square('1.75rem'), flexShrink: 0 },
	variants: {
		iconTone: { nav: { color: 'scrapscache.text' }, muted: { color: 'scrapscache.textMuted' } },
		danger: {
			true: { _hoverable: { bg: 'scrapscache.dangerSubtle', color: 'scrapscache.danger' } }
		},
		hitPad: {
			delete: {
				position: 'relative',
				_before: { position: 'absolute', inset: '-0.5rem', content: '""' }
			},
			count: { fontSize: 'label', fontVariantNumeric: 'tabular-nums', opacity: 0.7 }
		}
	}
});

export const sidebarStyles = {
	navLabel: css({ ...flexFill, ...truncateText, textAlign: 'left' }),
	/** Archive and Trash under the phone's label list, set off from it by a rule. */
	labelsPlaces: vstack({
		gap: '3xs',
		flexShrink: 0,
		w: 'full',
		mt: 'sm',
		pt: 'sm',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border'
	}),
	labelInput: css({
		flex: '1',
		textStyle: 'button',
		_placeholder: { fontWeight: 'body', ...mutedText }
	}),
	searchWrap: css({
		position: 'relative',
		mb: 'xs',
		mx: 'xs',
		flexShrink: 0
	}),
	searchIcon: css({
		pointerEvents: 'none',
		left: 'sm',
		...absoluteCenterY,
		...iconSm,
		...mutedText
	}),
	searchInput: css({
		w: 'full',
		h: '2.375rem',
		pl: '2.25rem',
		pr: 'sm',
		fontSize: 'body',
		_placeholder: mutedText
	}),
	// Under the create row, where a sighted eye lands after the field.
	createHint: css({ px: 'lg', pb: 'xs', textStyle: 'caption', ...mutedText }),
	renameError: css({ px: 'lg', pb: 'xs', textStyle: 'caption', color: 'scrapscache.danger' }),
	labelList: css({
		overflowY: 'auto',
		minH: 0,
		flex: '1',
		pr: '3xs',
		// Rows keep their own height and the list scrolls. As flex children they
		// would otherwise share the space out and squash as labels are added.
		'& > *': { flexShrink: 0 }
	}),
	labelRowContainer: css({
		position: 'relative',
		w: 'full',
		rounded: 'row',
		// The action tray waits just outside this edge until a swipe pulls it in.
		overflow: 'hidden'
	}),
	// A swiped row narrows by exactly the tray's width, uncovering it.
	labelSwipeRow: css({
		w: 'full',
		transitionProperty: 'width, background-color',
		transitionDuration: '200ms',
		transitionTimingFunction: 'cubic-bezier(0.2, 0, 0, 1)'
	}),
	// Anchored to the row's trailing edge, so it follows the width the row gives
	// up instead of lying under it.
	labelTray: css({
		position: 'absolute',
		insetY: 0,
		left: '100%',
		w: '5.5rem',
		display: 'flex',
		alignItems: 'center',
		justifyContent: 'center',
		gap: 'xs',
		transitionProperty: 'transform',
		transitionDuration: '200ms',
		transitionTimingFunction: 'cubic-bezier(0.2, 0, 0, 1)'
	}),
	// The sidebar is a transformed, clipped box; its dialogs belong to the app
	// frame instead.
	dialogPortal: css({ position: 'absolute', inset: 0, zIndex: 80 }),
	// Three actions never fit the small dialog's row, and wrapping strands the
	// last one under the others. Stack them instead, Cancel (the first) at the bottom.
	stackedDialogActions: css({
		flexDirection: 'column',
		alignItems: 'stretch',
		gap: 'xs',
		'& > :first-child': { order: 1 }
	}),
	dialogPositioner: css({
		position: 'absolute',
		inset: 0,
		display: 'flex',
		alignItems: { base: 'flex-end', sm: 'center' },
		justifyContent: 'center',
		p: 'lg'
	}),
	labelHazeOverlay: css({
		position: 'absolute',
		inset: 0,
		zIndex: 10,
		display: 'flex',
		alignItems: 'center',
		justifyContent: 'center',
		gap: 'xs',
		bg: 'scrapscache.backdropMuted',
		backdropFilter: 'blur(8px)',
		rounded: 'row',
		transition: 'opacity 150ms ease'
	})
};

// One container morphs between the tick rail and the version list (Ark's TOC hover pattern).
const historyMotion = {
	transitionDuration: '240ms',
	transitionTimingFunction: 'cubic-bezier(0.2, 0, 0, 1)',
	_motionReduce: { transitionDuration: '0ms' }
} as const;
const historySwapState = (enter: string, exit: string) => ({
	'&[data-state=open]': { animation: `${enter} 200ms cubic-bezier(0.2, 0, 0, 1)` },
	'&[data-state=closed]': { animation: `${exit} 120ms ease-in` },
	_motionReduce: { animation: 'none !important' },
	_hidden: { display: 'none !important' }
});

export const historyStyles = {
	// Spans the editor between header and footer so the rail centres and the card can overflow it.
	railAnchor: css({
		position: 'absolute',
		top: '4.5rem',
		bottom: '4.5rem',
		right: '2xs',
		_touch: { right: 0 },
		zIndex: 11,
		display: 'flex',
		alignItems: 'center',
		pointerEvents: 'none'
	}),
	rail: css({
		position: 'relative',
		display: 'grid',
		pointerEvents: 'auto',
		w: '1.5rem',
		// A wider rail with more space between ticks gives fingers a usable scrubbing strip.
		_touch: { w: '2.25rem', h: 'calc(var(--history-ticks) * 12px + 1.25rem)' },
		// --history-ticks / --history-rows are per-instance counts; the sizes stay here.
		h: 'calc(var(--history-ticks) * 7px + 1.25rem)',
		maxH: 'full',
		overflow: 'hidden',
		borderWidth: 'hairline',
		borderColor: 'transparent',
		rounded: 'card',
		animation: 'fadeIn 200ms ease-out',
		transitionProperty: 'width, height, background-color, border-color, box-shadow, border-radius',
		...historyMotion,
		'&[data-expanded]': {
			w: 'min(17rem, calc(var(--app-frame-width) - 2rem))',
			h: 'calc(var(--history-rows) * 2.75rem + 2.75rem)',
			bg: 'scrapscache.surface',
			borderColor: 'scrapscache.border',
			boxShadow: 'popover',
			rounded: 'dialog'
		}
	}),
	swap: css({
		w: 'full',
		h: 'full',
		minH: 0,
		// Pin the track to the rail so the fixed-width panel overflows leftward while it expands.
		gridTemplateColumns: 'minmax(0, 1fr)',
		gridTemplateRows: 'minmax(0, 1fr)'
	}),
	ticksLayer: css({ ...historySwapState('fadeIn', 'fadeOut'), w: 'full', h: 'full' }),
	trigger: css({
		...column,
		alignItems: 'flex-end',
		justifyContent: 'center',
		gap: '5px',
		w: 'full',
		h: 'full',
		px: '2xs',
		...interactive,
		// Dragging along the rail scrubs versions instead of scrolling the note.
		touchAction: 'none',
		_touch: { gap: '10px' },
		// The growing tick under the pointer is the hover feedback, as in T3 Code.
		rounded: 'card'
	}),
	tick: css({
		display: 'block',
		flexShrink: 0,
		h: '2px',
		bg: 'scrapscache.textMuted',
		opacity: 0.5,
		rounded: 'pill',
		transitionProperty: 'width, opacity, background-color',
		...historyMotion,
		'&[data-active]': { w: '1rem !important', bg: 'scrapscache.text', opacity: 1 },
		'&[data-hovered]': { w: '1.25rem !important', bg: 'scrapscache.text', opacity: 0.85 }
	}),
	tickCard: css({
		position: 'absolute',
		right: 'calc(100% + 0.5rem)',
		w: '17rem',
		maxW: 'calc(var(--app-frame-width) - 4rem)',
		px: 'md',
		py: 'sm',
		transform: 'translateY(-50%)',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		rounded: 'card',
		boxShadow: 'popover',
		pointerEvents: 'none',
		animation: 'fadeIn 120ms ease-out',
		transitionProperty: 'top',
		transitionDuration: '120ms',
		transitionTimingFunction: 'cubic-bezier(0.2, 0, 0, 1)',
		_motionReduce: { animation: 'none', transitionDuration: '0ms' }
	}),
	tickCardTitle: css({
		...rowCenter,
		justifyContent: 'space-between',
		gap: 'sm',
		textStyle: 'label',
		fontWeight: 'heading',
		fontVariantNumeric: 'tabular-nums'
	}),
	tickCardText: css({ ...truncateText, mt: '3xs', textStyle: 'caption' }),
	tickDiff: css({
		...column,
		gap: '3xs',
		mt: 'xs',
		pt: 'xs',
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		textStyle: 'caption'
	}),
	tickDiffLine: css({ ...truncateText }),
	tickDiffMore: css({ textStyle: 'caption' }),
	panelLayer: css({
		...historySwapState('swapIn', 'fadeOut'),
		justifySelf: 'end',
		w: '17rem',
		maxW: 'calc(var(--app-frame-width) - 1rem)',
		h: 'full',
		minH: 0,
		transformOrigin: 'right center'
	}),
	panel: css({ ...column, w: 'full', h: 'full', minH: 0 }),
	panelHeader: css({
		...rowCenter,
		justifyContent: 'space-between',
		flexShrink: 0,
		h: '2.25rem',
		px: 'md',
		textStyle: 'overline'
	}),
	panelCount: css({ textStyle: 'caption', fontVariantNumeric: 'tabular-nums' }),
	list: css({
		minH: 0,
		flex: '1',
		overflowY: 'auto',
		px: '2xs',
		pb: '2xs'
	}),
	row: css({
		...column,
		justifyContent: 'center',
		w: 'full',
		h: '2.75rem',
		px: 'sm',
		textAlign: 'left',
		...interactive,
		rounded: 'row',
		outline: 'none',
		transitionProperty: 'background-color, opacity',
		transitionDuration: '120ms',
		_hoverable: { bg: 'scrapscache.interactiveHover' },
		_active: { bg: 'scrapscache.interactiveActive' },
		'&[data-loading]': { opacity: 0.55, animation: 'pulse 1.2s ease-in-out infinite' },
		'&[aria-current]': { bg: 'scrapscache.accentSubtle' }
	}),
	rowTop: css({ ...rowCenter, justifyContent: 'space-between', gap: 'sm', minW: 0 }),
	rowLabel: css({ ...rowCenter, gap: 'xs', minW: 0 }),
	rowBadge: css({
		px: 'xs',
		textStyle: 'micro',
		color: 'scrapscache.accent',
		// Outlined, so it stays visible on the highlighted current row.
		borderWidth: 'hairline',
		borderColor: 'currentColor',
		rounded: 'pill'
	}),
	rowTime: css({
		textStyle: 'label',
		color: 'scrapscache.text',
		fontVariantNumeric: 'tabular-nums',
		'[aria-current] &': { color: 'scrapscache.accent' }
	}),
	rowStats: css({
		display: 'flex',
		gap: '2xs',
		flexShrink: 0,
		textStyle: 'caption',
		fontVariantNumeric: 'tabular-nums'
	}),
	added: css({ color: 'scrapscache.success' }),
	removed: css({ color: 'scrapscache.danger' }),
	rowSummary: css({ ...truncateText, textStyle: 'caption' }),
	message: css({ px: 'sm', py: 'sm', textStyle: 'caption' }),
	bar: css({
		position: 'absolute',
		bottom: 'lg',
		// Centred by auto margins, not a transform: the whole width stays available for sizing,
		// and the entry animation's transform cannot knock it off centre.
		insetInline: 0,
		mx: 'auto',
		zIndex: 4,
		display: 'flex',
		alignItems: 'center',
		gap: '2xs',
		w: 'fit-content',
		maxW: 'calc(100% - 1rem)',
		p: '2xs',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface',
		rounded: 'pill',
		boxShadow: 'popover',
		animation: 'cardIn',
		_motionReduce: { animation: 'none' }
	}),
	// Stepper and confirmation prompt share one grid cell so the bar keeps its size.
	barStack: css({ display: 'grid', flex: '1', minW: 0 }),
	barState: css({
		gridArea: '1 / 1',
		display: 'flex',
		alignItems: 'center',
		gap: '2xs',
		minW: 0,
		transitionProperty: 'opacity',
		transitionDuration: '150ms',
		// Hiding delays visibility until the fade ends; showing is visible at once, so the
		// incoming state can take focus immediately.
		'&[data-hidden]': {
			opacity: 0,
			visibility: 'hidden',
			transitionProperty: 'opacity, visibility'
		},
		_motionReduce: { transitionDuration: '0ms' }
	}),
	barLabel: css({
		...column,
		alignItems: 'center',
		flexShrink: 1,
		minW: 0,
		px: 'xs',
		animation: 'fadeIn 160ms ease-out',
		_motionReduce: { animation: 'none' }
	}),
	barTime: css({
		...truncateText,
		maxW: 'full',
		textStyle: 'label',
		fontVariantNumeric: 'tabular-nums'
	}),
	barDate: css({
		...truncateText,
		maxW: 'full',
		textStyle: 'caption',
		fontVariantNumeric: 'tabular-nums'
	}),
	barDivider: css({
		// Narrow screens need the room for the version date.
		display: { base: 'none', sm: 'block' },
		flexShrink: 0,
		alignSelf: 'stretch',
		w: 'hairline',
		my: 'xs',
		mx: '2xs',
		bg: 'scrapscache.border'
	}),
	// Concentric with the pill bar.
	barAction: css({ rounded: 'pill' }),
	barPrompt: css({ ...truncateText, flex: '1', minW: 0, px: 'sm', textStyle: 'label' }),
	barError: css({
		position: 'absolute',
		bottom: 'calc(100% + 0.5rem)',
		left: '50%',
		transform: 'translateX(-50%)',
		w: 'max-content',
		maxW: '18rem',
		px: 'sm',
		py: '2xs',
		textStyle: 'caption',
		color: 'scrapscache.danger',
		bg: 'scrapscache.surface',
		rounded: 'control',
		boxShadow: 'popover'
	})
};

export const topbarStyles = {
	/** The phone bar's view name; the buttons after it keep to the right. */
	phoneTitle: css({ ...flexFill, px: 'xs', textStyle: 'heading', ...truncateText }),
	/** Beside iPhone Duo's column: the view name heads the bar, ahead of the search field when one is shown. */
	columnTitle: css({ flexShrink: 0, maxW: '40%', px: 'xs', textStyle: 'heading', ...truncateText }),
	/** Sync and settings beside iPhone Duo's column: each a glass circle in the column's stack. */
	/**
	 * The bar's own holder for the column's controls. Its children go to the column's
	 * stack (portalToColumnActions) and the holder stays, empty, where it was rendered.
	 */
	columnActions: css({ display: 'contents' }),
	/** The search field wears the note bar's frame and its order: words from the left edge, icon at the end. */
	searchBox: hstack({
		minW: 0,
		flex: '1',
		pl: { base: 'md', sm: 'lg' },
		pr: 'xs',
		gap: '3xs',
		...TOP_ROW_FIELD
	}),
	searchInput: css({
		h: 'full',
		flex: '1',
		minW: 0,
		px: '0',
		appearance: 'none',
		textStyle: 'subtitle',
		_placeholder: mutedText
	}),
	/** The magnifier's box: the size of the note bar's buttons, so it stands where the last one does. */
	searchMark: center({
		flexShrink: 0,
		w: { base: '2rem', md: '2.5rem' },
		h: { base: '2rem', md: '2.5rem' },
		...mutedText
	}),
	/** Clear search replaces the magnifier without shifting its neighbours. */
	searchClear: css({ flexShrink: 0 }),
	/** On a wide window the field takes the note bar's box in the top row, on every view. */
	searchBoxCentred: css({ maxW: '40rem', ml: 'auto' }),
	/**
	 * Search and its close button stand right after the bar, within reach of it: the bar
	 * and the button are centred as one group, the button taking the free space on its far side.
	 */
	searchToggle: css({ mr: 'auto' }),
	/** That button's place, on a view that has no note bar to switch to. */
	searchToggleSpace: css({ w: '2.5rem', flexShrink: 0, mr: 'auto' }),
	syncIcon: css({ display: 'block' })
};

/** The phone's bottom tab bar: four places, the current one lit. */
export const phoneTabsStyles = {
	bar: css({
		display: 'flex',
		alignItems: 'stretch',
		h: 'var(--app-tabbar-height)',
		flexShrink: 0,
		borderTopWidth: 'hairline',
		borderColor: 'scrapscache.border',
		bg: 'scrapscache.surface'
	}),
	tab: css({
		...column,
		alignItems: 'center',
		justifyContent: 'center',
		gap: '3xs',
		flex: '1',
		minW: 0,
		px: 'xs',
		textStyle: 'caption',
		...mutedText,
		cursor: 'pointer',
		outline: 'none',
		transition: 'color 120ms ease',
		'&[aria-current="page"], &[aria-pressed="true"], &[aria-expanded="true"]': {
			color: 'scrapscache.text'
		},
		'&[aria-current="page"] [data-tab-icon], &[aria-pressed="true"] [data-tab-icon], &[aria-expanded="true"] [data-tab-icon]':
			{
				bg: 'scrapscache.navigationActive',
				color: 'scrapscache.navigationActiveText'
			},
		// While the palette is up it covers the place, so Search is the one thing lit.
		_paletteUp: {
			'&[aria-current="page"]': mutedText,
			'&[aria-current="page"] [data-tab-icon]': { bg: 'transparent', color: 'inherit' }
		},
		'&:focus-visible [data-tab-icon]': { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' }
	}),
	tabIcon: css({
		...gridCenter,
		w: '3rem',
		h: '1.5rem',
		rounded: 'pill',
		transition: 'background-color 120ms ease, color 120ms ease'
	}),
	tabLabel: css({ whiteSpace: 'nowrap' }),
	// iPhone Duo's status column, folded or open: the column's controls stand in it,
	// outside the app frame, in the glass iOS gives its own. The stack keeps between
	// the bands iOS reports at the column's top and bottom (the island, the status
	// cluster; see src/lib/native/reservedRegions.ts) and gathers at the bottom.
	// With the keyboard up there is no room for it under the clock, so it goes, as
	// the phone's bar does; the keys have their own way out. It goes from sight only:
	// settings opened from it stay anchored to its circle while their field takes the
	// keys, where a collapsed stack would leave the menu at the screen's corner.
	stack: css({
		position: 'fixed',
		top: 'var(--app-rail-top)',
		// A breath above the home indicator, or the island when it is at the bottom.
		bottom: 'calc(max(var(--app-inset-bottom), var(--app-rail-bottom)) + 1.25rem)',
		// Centred where iOS centres the island and the clock: on the camera, which the
		// shell reports; the column's own middle otherwise.
		transform: 'translateX(var(--app-rail-shift))',
		display: 'flex',
		flexDirection: 'column',
		alignItems: 'center',
		gap: 'sm',
		zIndex: 20,
		// Gathered at the bottom while it fits. When it does not (the folded phone on its
		// side, before the shell reports where the island is), it starts at its head, New
		// note, and the rest scrolls into reach rather than being cut off.
		'& > :first-child': { mt: 'auto' },
		overflowX: 'hidden',
		overflowY: 'auto',
		overscrollBehavior: 'contain',
		scrollbarWidth: 'none',
		// A modal dialog (the palette, sync) turns the body's pointer events off; the
		// column keeps its own, so a place still answers a finger and the dialog goes.
		pointerEvents: 'auto',
		'html.keyboard-open &': { visibility: 'hidden' }
	}),
	stackRight: css({ right: 0, w: 'var(--app-inset-right)' }),
	stackLeft: css({ left: 0, w: 'var(--app-inset-left)' }),
	// The column's circles: New note at the top, then sync and settings, sent here from
	// the bar (Topbar portals them in), each in its own glass circle.
	actions: css({
		...column,
		alignItems: 'center',
		gap: 'sm',
		flexShrink: 0,
		'& button': {
			...gridCenter,
			w: '3rem',
			h: '3rem',
			rounded: 'full',
			...glassSurface,
			color: 'scrapscache.text',
			transition: 'background-color 120ms ease, color 120ms ease',
			// A finger darkens the circle at once; an open menu or sync dialog keeps it lit.
			_active: { bg: 'scrapscache.columnGlassPressed' },
			'&[aria-expanded="true"]': {
				bg: 'scrapscache.navigationActive',
				color: 'scrapscache.navigationActiveText'
			}
		}
	}),
	/** The places in one pill, icons alone; the name stays for assistive technology. */
	pill: css({
		...column,
		alignItems: 'center',
		gap: '3xs',
		py: '2xs',
		px: '2xs',
		rounded: 'pill',
		...glassSurface,
		flexShrink: 0
	}),
	pillTab: css({
		...gridCenter,
		w: '2.5rem',
		h: '2.5rem',
		rounded: 'full',
		...mutedText,
		cursor: 'pointer',
		outline: 'none',
		transition: 'background-color 120ms ease, color 120ms ease',
		// A finger on a place darkens it at once; the current place and an open palette stay lit.
		_active: { bg: 'scrapscache.columnGlassPressed' },
		'&[aria-current="page"], &[aria-pressed="true"], &[aria-expanded="true"]': {
			bg: 'scrapscache.navigationActive',
			color: 'scrapscache.navigationActiveText'
		},
		// While the palette is up it covers the place, so Search is the one thing lit.
		_paletteUp: { '&[aria-current="page"]': { bg: 'transparent', ...mutedText } },
		'&:focus-visible': { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' }
	}),
	pillIcon: css(gridCenter),
	pillLabel: css({ srOnly: true })
};

export const topbarSyncTone = {
	normal: '',
	warning: css({ color: 'scrapscache.warning' }),
	danger: css({ color: 'scrapscache.danger' })
} as const;

// A checked task line dims its text and every token in it by pointing the colours
// they use at the muted one. Opacity would also wash out a selection across it.
// The warning colour also paints the find bar's current match on that line, so
// Markdown tokens dim through their own variables rather than through the token.
const markdownCheckedDim = {
	color: 'scrapscache.textMuted',
	'--colors-scrapscache-text': 'token(colors.scrapscache.textMuted)',
	'--colors-scrapscache-accent': 'token(colors.scrapscache.textMuted)',
	'--colors-scrapscache-code-string': 'token(colors.scrapscache.textMuted)',
	'--colors-scrapscache-success': 'token(colors.scrapscache.textMuted)',
	'--markdown-heading-color': 'token(colors.scrapscache.textMuted)',
	'--markdown-heading-marker': 'token(colors.scrapscache.textMuted)',
	'--markdown-emphasis-color': 'token(colors.scrapscache.textMuted)',
	'--markdown-emphasis-marker': 'token(colors.scrapscache.textMuted)',
	'--markdown-code-color': 'token(colors.scrapscache.textMuted)',
	'--markdown-code-marker': 'token(colors.scrapscache.textMuted)'
} as const;

const markdownSyntaxColorStyles = css({
	// Settings > Text and code > Markdown: each syntax kind takes its colour from the
	// document attribute (defaulting to amber headings/code and blue emphasis). Declared
	// here, inside any coloured noteSurface, so semantic tokens resolve against onNote.*.
	'--markdown-heading-color': 'token(colors.scrapscache.warning)',
	'--markdown-heading-marker': 'token(colors.scrapscache.warning)',
	'--markdown-heading-weight': 'inherit',
	'--markdown-emphasis-color': 'token(colors.scrapscache.accent)',
	'--markdown-emphasis-marker': 'token(colors.scrapscache.accent)',
	'--markdown-strong-weight': 'inherit',
	'--markdown-emphasis-style': 'normal',
	'--markdown-strike-decoration': 'none',
	'--markdown-code-color': 'token(colors.scrapscache.warning)',
	'--markdown-code-marker': 'token(colors.scrapscache.warning)',
	'[data-markdown-heading="none"] &': {
		'--markdown-heading-color': 'inherit',
		'--markdown-heading-marker': 'token(colors.scrapscache.textMuted)',
		'--markdown-heading-weight': 'token(fontWeights.strong)'
	},
	'[data-markdown-heading="blue"] &': {
		'--markdown-heading-color': 'token(colors.scrapscache.accent)',
		'--markdown-heading-marker': 'token(colors.scrapscache.accent)'
	},
	'[data-markdown-heading="green"] &': {
		'--markdown-heading-color': 'token(colors.scrapscache.success)',
		'--markdown-heading-marker': 'token(colors.scrapscache.success)'
	},
	'[data-markdown-heading="rose"] &': {
		'--markdown-heading-color': 'token(colors.scrapscache.overdue)',
		'--markdown-heading-marker': 'token(colors.scrapscache.overdue)'
	},
	'[data-markdown-emphasis="none"] &': {
		'--markdown-emphasis-color': 'inherit',
		'--markdown-emphasis-marker': 'token(colors.scrapscache.textMuted)',
		'--markdown-strong-weight': 'token(fontWeights.strong)',
		'--markdown-emphasis-style': 'italic',
		'--markdown-strike-decoration': 'line-through'
	},
	'[data-markdown-emphasis="amber"] &': {
		'--markdown-emphasis-color': 'token(colors.scrapscache.warning)',
		'--markdown-emphasis-marker': 'token(colors.scrapscache.warning)'
	},
	'[data-markdown-emphasis="green"] &': {
		'--markdown-emphasis-color': 'token(colors.scrapscache.success)',
		'--markdown-emphasis-marker': 'token(colors.scrapscache.success)'
	},
	'[data-markdown-emphasis="rose"] &': {
		'--markdown-emphasis-color': 'token(colors.scrapscache.overdue)',
		'--markdown-emphasis-marker': 'token(colors.scrapscache.overdue)'
	},
	'[data-markdown-code="none"] &': {
		'--markdown-code-color': 'inherit',
		'--markdown-code-marker': 'token(colors.scrapscache.textMuted)'
	},
	'[data-markdown-code="blue"] &': {
		'--markdown-code-color': 'token(colors.scrapscache.accent)',
		'--markdown-code-marker': 'token(colors.scrapscache.accent)'
	},
	'[data-markdown-code="green"] &': {
		'--markdown-code-color': 'token(colors.scrapscache.success)',
		'--markdown-code-marker': 'token(colors.scrapscache.success)'
	},
	'[data-markdown-code="rose"] &': {
		'--markdown-code-color': 'token(colors.scrapscache.overdue)',
		'--markdown-code-marker': 'token(colors.scrapscache.overdue)'
	},
	'html &': {
		'&[data-checked], & [data-checked]': markdownCheckedDim
	}
});

export const markdownStyles = cx(
	markdownSyntaxColorStyles,
	css({
		w: 'full',
		maxW: 'full',
		overflowWrap: 'break-word',
		wordBreak: 'break-word',
		color: 'scrapscache.text',
		'& h1, & h2, & h3, & h4, & h5, & h6': {
			fontWeight: 'strong',
			lineHeight: 'tight',
			color: 'scrapscache.text'
		},
		'& h1': { fontSize: '1.35em', mt: 'md', mb: 'xs' },
		'& h2': { fontSize: '1.2em', mt: 'md', mb: 'xs' },
		'& h3': { fontSize: '1.05em', mt: 'sm', mb: '2xs' },
		'& h4, & h5, & h6': { fontSize: '1em', mt: 'xs', mb: '2xs' },
		'& blockquote': {
			borderLeftWidth: '3px',
			borderColor: 'scrapscache.accent',
			pl: 'md',
			my: 'sm',
			color: 'scrapscache.textMuted',
			fontStyle: 'italic'
		},
		'& ul': {
			listStyleType: 'disc',
			pl: 'lg',
			my: 'xs'
		},
		'& ol': {
			listStyleType: 'decimal',
			pl: 'lg',
			my: 'xs'
		},
		'& li': {
			my: '2xs'
		},
		'& li.task-list-item, & li:has(> input[type="checkbox"])': {
			listStyleType: 'none',
			pl: 0
		},
		// The editor's task toggle is a checkbox drawn by the checklist recipe, not a rendered Markdown one.
		'& input[type="checkbox"]:not([data-checklist-toggle])': {
			accentColor: 'token(colors.scrapscache.accent)',
			mr: 'xs',
			verticalAlign: 'middle'
		},
		'& hr': {
			border: 0,
			borderTopWidth: 'hairline',
			borderColor: 'scrapscache.border',
			my: 'md'
		},
		'& a, & .markdown-link': {
			color: 'scrapscache.accent',
			textDecoration: 'underline',
			textUnderlineOffset: '2px',
			_hoverable: { opacity: 0.8 }
		},
		'& img': {
			maxW: 'full',
			h: 'auto',
			rounded: 'control',
			my: 'xs'
		},
		'& strong': {
			fontWeight: 'strong'
		},
		'& em': {
			fontStyle: 'italic'
		},
		'& del': {
			textDecoration: 'line-through'
		},
		// Width 0 with min-width 100% keeps the scrollport as wide as the note.
		// A max-content table otherwise stretches the contenteditable, and the editor clips it.
		'& .markdown-block-scroll': {
			w: '0',
			minW: 'full',
			maxW: 'full',
			overflowX: 'auto',
			overscrollBehaviorX: 'contain',
			touchAction: 'pan-x pan-y pinch-zoom',
			borderRadius: 'inherit'
		},
		'& .markdown-raw-table': {
			fontFamily: 'sans',
			whiteSpace: 'pre',
			overflowWrap: 'normal',
			wordBreak: 'normal'
		},
		'&.markdown-content .markdown-raw-table': {
			maxW: 'full',
			overflowX: 'auto',
			overscrollBehaviorX: 'contain',
			px: 'md',
			py: 'sm'
		},
		'& .markdown-table-scroll, & .markdown-code-block': {
			w: '0',
			minW: 'full',
			maxW: 'full',
			overflowX: 'auto',
			overscrollBehaviorX: 'contain',
			my: 'sm'
		},
		// The bar is inserted after the scrollport. The frame keeps that bar inside the table.
		'& .markdown-table-frame': {
			display: 'flex',
			flexDirection: 'column',
			w: 'full',
			minW: 0,
			maxW: 'full',
			my: 'sm'
		},
		'& .markdown-table-frame > .markdown-table-scroll': { my: 0 },

		'& .markdown-block-shell, & .markdown-block-surface': {
			rounded: 'control',
			bg: 'scrapscache.surfaceSubtle'
		},
		'& .markdown-block-shell': {
			display: 'flex',
			flexDirection: 'column',
			position: 'relative',
			w: 'full',
			minW: 0,
			maxW: 'full',
			my: 'sm'
		},
		'& .markdown-block-copy': {
			position: 'absolute',
			top: '2xs',
			right: '2xs',
			zIndex: 2,
			...gridCenter,
			...square('1.75rem'),
			border: 0,
			rounded: 'compact',
			bg: 'scrapscache.surface',
			color: 'scrapscache.textMuted',
			boxShadow: 'sm',
			transition: 'background-color 120ms ease, border-color 120ms ease, color 120ms ease',
			...clickable,
			_hoverable: { bg: 'scrapscache.surface', color: 'scrapscache.text' }
		},
		'& .markdown-table': {
			w: 'max-content',
			minW: 'full',
			borderCollapse: 'collapse',
			textAlign: 'left'
		},
		'& .markdown-table th, & .markdown-table td': {
			borderBottomWidth: 'hairline',
			borderColor: 'scrapscache.border',
			py: 'xs',
			px: 'list',
			verticalAlign: 'top',
			whiteSpace: 'nowrap'
		},
		// Columns are parted by the same hairline as rows.
		'& .markdown-table th + th, & .markdown-table td + td': { borderLeftWidth: 'hairline' },
		'& .markdown-table th': { fontWeight: 'strong' },
		'& .markdown-table tr:last-child td': { borderBottom: 0 },
		'& .markdown-code-block, & .markdown-code-block code, & .markdown-editor-code-block': {
			color: 'scrapscache.text',
			fontFamily: 'sans',
			// Settings > Text and code may give code its own size; otherwise it follows the text.
			fontSize: 'var(--code-font-size, token(fontSizes.compact))',
			lineHeight: 'body'
		},
		'& .markdown-block-scroll.markdown-editor-code-block': { py: 'sm' },
		// Backticks are drawn at the top of their line, so a closing fence carries its own
		// space beneath: with the full padding as well it would sit far from the frame's edge.
		// What is left keeps the caret on that row off the edge.
		'& .markdown-block-scroll.markdown-editor-code-block:has(> [data-markdown-code-fence]:last-child)':
			{ pb: '3xs' },
		'& .markdown-code-block code': {
			display: 'block',
			minW: 'max-content',
			py: 'md',
			_codeWrap: { minW: 0 }
		},
		'& .markdown-editor-code-block [data-markdown-code-line], & .markdown-editor-code-block [data-markdown-code-fence]':
			{
				w: 'max-content',
				minW: 'full',
				flexWrap: 'nowrap',
				padding: '0 2.75rem 0 0.75rem'
			},
		'& .markdown-code-fence-info': { color: 'scrapscache.codeComment' },
		'& .markdown-block-copy svg': square('0.875rem'),
		// max-content on an empty line is 0 wide, so the caret has no box to land in.
		// Grow to the row, which is already at least as wide as the code block.
		// In the editor, `&.markdown-raw [data-line-text]` below outranks this white-space,
		// so code lines being edited wrap; Settings > Text and code says so.
		'& .markdown-editor-code-line': {
			display: 'block',
			position: 'relative',
			minH: '1lh',
			outline: 'none',
			w: 'auto',
			minW: 'auto',
			maxW: 'none',
			flex: '1 0 auto',
			whiteSpace: 'pre',
			overflowWrap: 'normal',
			wordBreak: 'normal'
		},
		'& .markdown-raw-code-block [data-editor-line]': { padding: '0 2.75rem 0 0.75rem' },
		'& .markdown-code-line': {
			display: 'block',
			minW: 'max-content',
			px: 'md',
			whiteSpace: 'pre',
			_codeWrap: { minW: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
		},
		'& .markdown-code-token-keyword': { color: 'scrapscache.accent' },
		'& .markdown-code-token-string': { color: 'scrapscache.codeString' },
		'& .markdown-code-token-number': { color: 'scrapscache.warning' },
		'& .markdown-code-token-title': { color: 'scrapscache.success' },
		'& .markdown-code-token-type': { color: 'scrapscache.overdue' },
		'& .markdown-code-token-comment': { color: 'scrapscache.codeComment', fontStyle: 'italic' },
		'& .markdown-code-token-flag': { color: 'scrapscache.accent' },
		'& .markdown-editor-table-scroll': {
			w: '0',
			minW: 'full',
			maxW: 'full',
			overflowX: 'auto'
		},
		'& .markdown-editor-table': {
			display: 'table',
			w: 'max-content',
			minW: 'full',
			borderCollapse: 'collapse'
		},
		'& .markdown-editor-table [data-markdown-table-row]': { display: 'table-row' },
		'& .markdown-editor-table-line': { display: 'contents' },
		'& .markdown-raw-table-marker': { color: 'scrapscache.textMuted' },
		'& .markdown-editor-table-cell': {
			display: 'table-cell',
			minW: '4ch',
			minH: '1lh',
			py: 'xs',
			px: 'list',
			borderBottomWidth: 'hairline',
			borderColor: 'scrapscache.border',
			verticalAlign: 'top',
			whiteSpace: 'nowrap'
		},
		// The hidden pipe sits between two cells, so the next cell is a later sibling.
		'& .markdown-editor-table-cell ~ .markdown-editor-table-cell': { borderLeftWidth: 'hairline' },
		'& .markdown-editor-table-header-cell': { fontWeight: 'strong' },
		'& .markdown-editor-table [data-markdown-table-row]:last-child .markdown-editor-table-cell': {
			borderBottom: 0
		},
		'& .markdown-editor-table [data-markdown-table-row][data-markdown-table-separator]': {
			display: 'none'
		},
		'& [data-markdown-editor-table] .markdown-editor-table [data-markdown-table-row]:first-child .markdown-editor-table-cell.markdown-table-last-cell':
			{ paddingRight: '2.75rem' },
		'& .markdown-token-marker-hidden': { display: 'none' },
		// A photo's place in the text: a chip with the photo's name that opens it.
		'& .markdown-token-photo': {
			display: 'inline-flex',
			alignItems: 'center',
			maxW: 'full',
			paddingInline: 'sm',
			paddingBlock: '1px',
			rounded: 'full',
			borderWidth: 'hairline',
			borderColor: 'scrapscache.border',
			bg: 'scrapscache.accentSubtle',
			color: 'scrapscache.accent',
			fontSize: '0.92em',
			whiteSpace: 'nowrap',
			overflow: 'hidden',
			verticalAlign: 'baseline',
			cursor: 'pointer',
			transitionProperty: 'border-color',
			transitionDuration: 'fast',
			_before: {
				content: '""',
				flex: 'none',
				// Not a gap: a search result cuts the name into runs, and a gap would part those too.
				marginRight: '2xs',
				w: '0.9em',
				h: '0.9em',
				bg: 'currentColor',
				maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect width='18' height='18' x='3' y='3' rx='2'/%3E%3Ccircle cx='9' cy='9' r='2'/%3E%3Cpath d='m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21'/%3E%3C/svg%3E")`,
				maskRepeat: 'no-repeat',
				maskSize: 'contain'
			},
			_hoverable: { borderColor: 'scrapscache.accent' }
		},
		// Shown read-only, on a card, the chip is text: only the editor opens a photo from
		// it, so a pointer there would promise what the card's own tap delivers instead.
		'&[data-note-body-display] .markdown-token-photo': {
			cursor: 'inherit',
			_hoverable: { borderColor: 'scrapscache.border' }
		},
		// The photo is gone (removed on another device): the chip stays readable but does nothing.
		'& .markdown-token-photo-missing': {
			color: 'scrapscache.textMuted',
			bg: 'transparent',
			textDecoration: 'line-through',
			cursor: 'default',
			_hoverable: { borderColor: 'scrapscache.border' }
		},
		'& .markdown-token-strong': { fontWeight: 'strong' },
		'& .markdown-token-emphasis': { fontStyle: 'italic' },
		'& .markdown-token-strikethrough': {
			textDecorationLine: 'line-through',
			textDecorationThickness: '1.5px'
		},
		'& .markdown-token-code': { color: 'var(--markdown-code-color)' },
		'& :is(.markdown-token-heading-1, .markdown-token-heading-2, .markdown-token-heading-3, .markdown-token-heading-4, .markdown-token-heading-5, .markdown-token-heading-6)':
			{ fontWeight: 'strong' },
		'& .markdown-token-heading-1': { fontSize: '1.35em' },
		'& .markdown-token-heading-2': { fontSize: '1.2em' },
		'& .markdown-token-heading-3': { fontSize: '1.05em' },
		'& .markdown-token-marker': { color: 'var(--markdown-emphasis-marker)' },
		'& .markdown-token-marker.markdown-token-marker-code': { color: 'var(--markdown-code-marker)' },
		'& .markdown-token-marker.markdown-token-marker-heading': {
			color: 'var(--markdown-heading-marker)'
		},
		'&.markdown-raw': {
			fontFamily: 'sans',
			'& [data-line-text]:empty': { flex: '1 1 0%' },
			'& .markdown-token-marker:not(.markdown-token-marker-hidden)': { display: 'inline' },
			'& .markdown-token-code': { color: 'var(--markdown-code-color)' },
			'& :is(.markdown-token-heading-1, .markdown-token-heading-2, .markdown-token-heading-3, .markdown-token-heading-4, .markdown-token-heading-5, .markdown-token-heading-6)':
				{
					color: 'var(--markdown-heading-color)',
					fontSize: 'inherit',
					fontWeight: 'var(--markdown-heading-weight)'
				},
			'& .markdown-token-strong': {
				color: 'var(--markdown-emphasis-color)',
				fontWeight: 'var(--markdown-strong-weight)'
			},
			'& .markdown-token-emphasis': {
				color: 'var(--markdown-emphasis-color)',
				fontStyle: 'var(--markdown-emphasis-style)'
			},
			'& .markdown-token-strikethrough': {
				color: 'var(--markdown-emphasis-color)',
				textDecorationLine: 'var(--markdown-strike-decoration)'
			},
			'& [data-editor-line]': { w: 'full', minW: 0, flexWrap: 'wrap' },
			'& [data-line-text]': {
				w: 'auto',
				minW: 0,
				maxW: 'full',
				flex: '1 1 0%',
				whiteSpace: 'pre-wrap',
				overflowWrap: 'anywhere',
				wordBreak: 'normal'
			},
			'& .markdown-raw-table [data-editor-line], & .markdown-raw-code-block [data-editor-line]': {
				w: 'max-content',
				minW: 'full',
				flexWrap: 'nowrap',
				px: 'md'
			},
			'& .markdown-raw-table [data-line-text], & .markdown-raw-code-block [data-line-text]': {
				display: 'block',
				w: 'max-content',
				minW: 'max-content',
				maxW: 'none',
				flex: '0 0 auto',
				whiteSpace: 'pre',
				overflowWrap: 'normal',
				wordBreak: 'normal'
			}
		}
	})
);

export const undoBarStyles = {
	// In the overlay host, whose box is the app frame: the bar keeps to the frame's
	// corner, beside iPhone Duo's column rather than over its places.
	bar: css({
		position: 'absolute',
		zIndex: 70,
		left: 'lg',
		bottom: 'max(token(spacing.2xl), calc(var(--app-tabbar-height) + token(spacing.md)))',
		// With the keyboard up on a phone the tab bar is hidden and .app-overlay ends at the keys.
		'html.keyboard-open &': { bottom: 'md' },
		// With the keyboard up, an open composer's footer sits right above the keys;
		// float the undo bar above it so it never covers Attach/Canvas/Labels.
		'html.keyboard-open:has([data-note-composer][data-open]) &': { bottom: '4.75rem' },
		// Over an open note, float above its footer (never over footer controls).
		'html.editor-open &': { bottom: 'calc(var(--app-sheet-pad-bottom) + 4rem)' },
		'html.editor-open.editor-expanded &': { bottom: '4.5rem' },
		'html.editor-open.keyboard-open &': { bottom: '4.75rem' },
		'@media (min-width: 768px) and (max-height: 45rem)': {
			'html.editor-open &': { bottom: '4.75rem' },
			'html.editor-open.editor-expanded &': { bottom: '4.5rem' }
		},
		'@media (min-width: 768px) and (min-height: 45.0625rem)': {
			'html.editor-open:not(.editor-expanded):not(.keyboard-open) &': { bottom: '2xl' }
		},
		// Over an open photo, whose delete it takes back: above the viewer, clear of its thumbnails.
		'html:has([data-photo-viewer]) &': { zIndex: 85, bottom: '6rem !important' },
		...rowCenter,
		gap: 'sm',
		maxW: 'calc(var(--app-frame-width) - 2rem)',
		px: 'md',
		py: 'xs',
		...border,
		rounded: 'card',
		bg: 'scrapscache.surface',
		color: 'scrapscache.text',
		boxShadow: 'popover',
		textStyle: 'label'
	}),
	// A sentence may wrap: the bar is narrow on a phone, and cutting it loses the point.
	message: css({ minW: 0, overflowWrap: 'anywhere' })
};

/** VS Code-style find and replace bar pinned to the top of the note body while it scrolls. */
export const editorFindStyles = {
	bar: css({
		position: 'sticky',
		top: 'xs',
		zIndex: 2,
		display: 'flex',
		flexDirection: 'column',
		gap: '2xs',
		w: 'fit-content',
		maxW: 'full',
		ml: 'auto',
		mb: 'sm',
		p: '2xs',
		...border,
		rounded: 'card',
		bg: 'scrapscache.surface',
		boxShadow: 'popover'
	}),
	row: css({ ...rowCenter, gap: '2xs' }),
	field: css({ w: '13rem', maxW: 'calc(var(--app-frame-width) * 0.4)' }),
	count: css({
		minW: '4.5rem',
		textAlign: 'center',
		textStyle: 'caption',
		fontVariantNumeric: 'tabular-nums',
		whiteSpace: 'nowrap'
	}),
	toggle: css({
		'&[aria-pressed="true"]': { bg: 'scrapscache.accentSubtle', color: 'scrapscache.accent' }
	}),
	/** Matches drawn through the CSS Custom Highlight API, so the note's own DOM is untouched. */
	highlights: css({
		'& ::highlight(note-find-match)': { bg: 'scrapscache.warningSubtle' },
		'& ::highlight(note-find-current)': { bg: 'scrapscache.warning', color: 'scrapscache.bg' }
	})
};

/**
 * Extra cursors from Mod+D, drawn beside the editable text so its DOM stays the
 * editor's own, and looking like the browser's: one fill for the native and the extra
 * selections, and every caret in the focus colour, one pixel wide, blinking at the
 * native rate. An extra caret is redrawn whenever the cursors move, so its blink
 * restarts with the native caret's.
 */
export const multiCursorStyles = {
	look: css({
		caretColor: 'scrapscache.focus',
		'&::selection, & *::selection': { bg: 'scrapscache.selection' },
		'& ::highlight(note-extra-selection)': { bg: 'scrapscache.selection' }
	}),
	layer: css({ position: 'absolute', w: 0, h: 0, pointerEvents: 'none' }),
	caret: css({
		position: 'absolute',
		w: '1px',
		bg: 'scrapscache.focus',
		animation: 'caretBlink 1s steps(1, end) infinite',
		// Hidden with the native caret while the colour picker is up on a phone.
		'.editor-caret-hidden &': { visibility: 'hidden' }
	})
};

// Reminders agenda: the month beside grouped rows on a wide window, above them
// otherwise. A row is a note at one of its times; the open control under it is
// the keyboard's, the actions at its end sit over it.
export const reminderAgendaStyles = {
	// Beside the list the split runs to the feed's own bottom padding (split).
	page: css({ mdToLg: { pb: 0 } }),
	split: css({
		display: 'flex',
		flexDirection: 'column',
		gap: 'lg',
		// An open iPhone Duo or a small tablet: the calendar fills the left half, never
		// narrower than on a wide window (its day buttons would overlap beside a sidebar),
		// and stands still while the list beside it scrolls on its own (agenda). The split
		// is as tall as the feed (its size container, cqh), less the page's top padding,
		// so the feed itself has nothing to scroll. The feed's bottom padding (3xl, plus
		// an overlaid keyboard) is outside 100cqh.
		mdToLg: {
			display: 'grid',
			gridTemplateColumns: 'minmax(18rem, 1fr) minmax(0, 1fr)',
			gap: 'xl',
			h: 'calc(100cqh - token(spacing.lg))',
			// The row never outgrows the split, so the list ends at the feed's foot even
			// where the calendar is taller (a short screen, or a keyboard up); the
			// calendar then scrolls its own overflow (calendar).
			gridTemplateRows: 'minmax(0, 1fr)'
		},
		lg: { flexDirection: 'row', alignItems: 'flex-start', gap: '2xl' }
	}),
	calendar: css({
		w: 'full',
		maxW: '26rem',
		mx: 'auto',
		mdToLg: {
			maxW: 'none',
			mx: 0,
			display: 'flex',
			flexDirection: 'column',
			'& > .reminder-calendar': { flex: '1' },
			// Only where it is taller than the split; the feed never moves (split).
			minH: 0,
			overflowY: 'auto',
			overscrollBehavior: 'contain'
		},
		lg: { w: '18rem', flexShrink: 0, mx: 0, position: 'sticky', top: 0 }
	}),
	agenda: css({
		flex: '1',
		minW: 0,
		w: 'full',
		maxW: '48rem',
		mx: 'auto',
		md: { maxW: 'none', mx: 0 },
		// Beside the calendar the list is the only thing that scrolls (split). Its edges
		// leave room for a row's focus ring, which the scroller would otherwise clip.
		mdToLg: {
			minH: 0,
			overflowY: 'auto',
			overscrollBehavior: 'contain',
			px: '2xs',
			mx: '-2xs',
			pb: '2xs'
		}
	}),
	group: css({ '& + &': { mt: 'xl' } }),
	heading: hstack({ gap: 'sm', px: 'sm', mb: 'sm', alignItems: 'baseline' }),
	headingLabel: css({ textStyle: 'overline' }),
	headingCount: css({ textStyle: 'caption' }),
	headingOverdue: css({ color: 'scrapscache.overdue' }),
	headingDate: css({ ml: 'auto', textStyle: 'caption', ...mutedText }),
	list: css({ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 'xs' }),
	row: css({
		position: 'relative',
		display: 'grid',
		gridTemplateColumns: 'auto minmax(0, 1fr) auto',
		columnGap: 'md',
		alignItems: 'center',
		px: 'md',
		py: 'sm',
		minH: '3rem',
		rounded: 'row',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.borderFaint',
		bg: 'scrapscache.bg',
		boxShadow: 'sm',
		cursor: 'pointer',
		transition: 'box-shadow 150ms ease',
		_hoverable: { boxShadow: 'md' },
		_focusWithin: { boxShadow: '0 0 0 2px token(colors.scrapscache.focus)' },
		// Wide enough for a time in another year on one line.
		lg: { gridTemplateColumns: 'auto 8.5rem minmax(0, 1fr) auto' }
	}),
	dot: css({
		...KEEP_COLORS,
		w: '0.625rem',
		h: '0.625rem',
		rounded: 'pill',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.borderSubtle',
		flexShrink: 0
	}),
	/** The time column, on a wide window. */
	time: css({
		display: 'none',
		lg: { display: 'block', textStyle: 'label', lineHeight: 'compact' }
	}),
	/** The same time under the title, on a narrow one. */
	timeLine: css({ textStyle: 'caption', lg: { display: 'none' } }),
	/** Always on its own line under the time. */
	detail: css({
		display: 'flex',
		alignItems: 'center',
		gap: '2xs',
		textStyle: 'caption'
	}),
	overdue: css({ color: 'scrapscache.overdue' }),
	main: css({ minW: 0, display: 'flex', flexDirection: 'column', gap: '3xs', py: '3xs' }),
	title: css({ textStyle: 'bodyStrong', ...truncateText }),
	preview: css({
		display: 'none',
		lg: { display: 'block', textStyle: 'caption', ...mutedText, ...truncateText }
	}),
	labels: css({ display: 'flex', gap: '2xs', flexWrap: 'wrap', mt: '3xs' }),
	actions: css({
		position: 'relative',
		zIndex: 17,
		display: 'flex',
		gap: '3xs',
		alignItems: 'center'
	}),
	empty: css({ px: 'sm', py: 'sm', textStyle: 'bodyMuted' })
};

/** A day's mark on the reminder calendar: red while something on it is overdue. */
export const reminderCalendarDot = cva({
	base: {
		...KEEP_COLORS,
		h: '0.25rem',
		w: '0.25rem',
		rounded: 'pill',
		bg: 'scrapscache.accent'
	},
	variants: {
		overdue: { true: { bg: 'scrapscache.overdueStrong' } },
		legend: {
			true: { display: 'inline-block', mr: '2xs', verticalAlign: 'middle' },
			false: { position: 'absolute', bottom: '2xs' }
		}
	},
	defaultVariants: { legend: false }
});

export const reminderCalendarLegend = {
	row: hstack({ gap: 'md', mt: 'xs', px: 'sm', textStyle: 'caption', ...mutedText }),
	item: css({ display: 'inline-flex', alignItems: 'center' })
};

/** "Drop to attach" over a note that files are dragged onto: the editor's and the composer's. */
export const fileDropHintStyles = {
	root: css({
		pointerEvents: 'none',
		position: 'absolute',
		inset: 0,
		zIndex: 20,
		...gridCenter,
		rounded: 'inherit',
		borderWidth: 'strong',
		borderStyle: 'dashed',
		borderColor: 'scrapscache.accent',
		bg: 'scrapscache.accentSubtle'
	}),
	pill: hstack({
		gap: 'sm',
		rounded: 'pill',
		bg: 'scrapscache.surface',
		px: 'lg',
		py: 'sm',
		textStyle: 'button',
		boxShadow: 'sm'
	})
};

// The composer: a bar in the top bar that opens downward over the sync banner and
// feed without moving anything in the row or below it. Desktop and tablet centre it
// at a comfortable line width and align the open sheet to the closed bar; phone and
// overlay cases (iPhone Duo or a view without a composer while writing) span the
// whole row from its left padding to its right padding.
const COMPOSER_SHEET_AVAILABLE =
	'100dvh - var(--app-frame-top) - var(--app-inset-bottom) - var(--app-keyboard-top) - var(--app-keyboard-bottom) - var(--composer-top, 0.5rem)';

export const noteComposerStyles = {
	dock: css({
		flex: '1',
		minW: 0,
		h: COMPOSER_BAR_HEIGHT_PHONE,
		position: 'static',
		// On a phone the bar starts where the cards do (the feed's padding, lg), past the row's own.
		// From md up the search button follows the bar and takes the free space after it (topbarStyles.searchToggle).
		ml: { base: 'sm', sm: '2xs', md: 'auto' },
		'--composer-top': COMPOSER_TOP_PHONE,
		md: {
			position: 'relative',
			maxW: '40rem',
			h: COMPOSER_BAR_HEIGHT,
			'--composer-top': COMPOSER_TOP,
			'& > [data-note-composer][data-open]': {
				top: 0,
				left: 0,
				right: 0
			}
		}
	}),
	/** Overlay host for iPhone Duo and views without a composer while an open draft finishes. */
	dockOverlay: css({
		position: 'absolute',
		inset: 0,
		zIndex: 23,
		pointerEvents: 'none',
		'--composer-top': COMPOSER_TOP_PHONE,
		md: { '--composer-top': COMPOSER_TOP },
		'& > [data-note-composer]:not([data-open])': { display: 'none' }
	}),
	root: css({
		position: 'relative',
		w: 'full',
		rounded: 'card',
		'&[data-open]': {
			position: 'absolute',
			zIndex: 23,
			top: 'var(--composer-top, 0.5rem)',
			// The cards' edges: the sheet opens from the bar's own left edge.
			left: 'lg',
			right: 'lg',
			w: 'auto',
			pointerEvents: 'auto'
		}
	}),
	bar: hstack({
		gap: '3xs',
		pl: { base: 'md', sm: 'lg' },
		pr: 'xs',
		...TOP_ROW_FIELD
	}),
	prompt: css({
		flex: '1',
		minW: 0,
		h: 'full',
		textAlign: 'left',
		textStyle: 'subtitle',
		...mutedText,
		...truncateText,
		cursor: 'text',
		outline: 'none',
		_focusVisible: { color: 'scrapscache.text' }
	}),
	sheet: css({
		display: 'flex',
		flexDirection: 'column',
		rounded: 'card',
		borderWidth: 'hairline',
		borderColor: 'scrapscache.borderFaint',
		boxShadow: 'noteSheet',
		overflow: 'hidden',
		maxH: `calc(${COMPOSER_SHEET_AVAILABLE} - var(--app-tabbar-height) - token(spacing.sm))`,
		'html.keyboard-open &': {
			maxH: `calc(${COMPOSER_SHEET_AVAILABLE} - token(spacing.sm))`,
			'& [data-preview-panel]': {
				minH: 0,
				maxH: `min(20rem, 35dvh, max(0px, calc((${COMPOSER_SHEET_AVAILABLE}) * 0.35)), max(0px, calc(${COMPOSER_SHEET_AVAILABLE} - 4.5rem)))`
			}
		},
		'& > footer': { flexShrink: 0 },
		'& > [data-preview-dock]': { flexShrink: 0 }
	}),
	scroller: css({
		display: 'flex',
		flexDirection: 'column',
		flex: '1 1 auto',
		minH: 0,
		overflowY: 'auto',
		maxH: { base: 'none', md: 'calc(50vh + 3.5rem)' },
		'html.keyboard-open &': { maxH: 'none' }
	}),
	title: css({
		...growingTitleField,
		flexShrink: 0,
		px: 'lg',
		pt: 'md',
		// Sets the title off from the first line by about the step between two lines.
		pb: '2xs',
		bg: 'transparent',
		outline: 'none',
		textStyle: 'subtitleStrong',
		color: 'scrapscache.text',
		_placeholder: mutedText
	}),
	body: css({
		px: 'lg',
		pb: 'sm',
		'html.keyboard-open &': { pb: '2xs' }
	}),
	chip: css({
		flexShrink: 0,
		alignSelf: 'flex-start',
		mx: 'lg',
		mb: 'xs',
		rounded: 'pill',
		outline: 'none'
	}),
	done: css({ ml: 'xs' })
};
