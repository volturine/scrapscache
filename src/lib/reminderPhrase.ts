// Typed reminder times: "tomorrow 9am", "v piatok večer", "in 2 hours", and
// repeats: "every monday at 9", "každý deň o 8". chrono-node reads English and its
// other languages; Slovak and Czech have our own grammar. Each language loads on
// first use, so only the ones picked in Settings reach the device's memory.
import type { Chrono, ParsedComponents, ParsedResult, Parser } from 'chrono-node';
import type { TypedRepeat } from './reminderRepeatWords.js';

/** What one language made of the text. */
export interface PhraseReading {
	/** The part of the input that was understood. */
	text: string;
	date: Date;
	/** False when only a day was given; the picker's time then stays. */
	timeGiven: boolean;
	/** How it repeats, when the text said. */
	repeat?: TypedRepeat;
}

/** `repeats` when a repeat was read already and `text` is what the rest of it says. */
export type PhraseReader = (text: string, now: Date, repeats?: boolean) => PhraseReading | null;

/** The hour a time-of-day word means, in every language. */
export const VAGUE_HOURS = { morning: 8, noon: 12, afternoon: 15, evening: 18 } as const;

export const REMINDER_LANGUAGES = [
	{ code: 'en', name: 'English', example: 'tomorrow 9am' },
	{ code: 'sk', name: 'Slovenčina', example: 'zajtra o 9' },
	{ code: 'cs', name: 'Čeština', example: 'zítra v 9' },
	{ code: 'de', name: 'Deutsch', example: 'morgen um 9' },
	{ code: 'es', name: 'Español', example: 'mañana a las 9' },
	{ code: 'fr', name: 'Français', example: 'demain à 9h' },
	{ code: 'it', name: 'Italiano', example: 'domani alle 9' },
	{ code: 'nl', name: 'Nederlands', example: 'morgen om 9 uur' },
	{ code: 'pt', name: 'Português', example: 'amanhã às 9' },
	{ code: 'fi', name: 'Suomi', example: 'huomenna klo 9' },
	{ code: 'id', name: 'Bahasa Indonesia', example: 'besok jam 9' },
	{ code: 'ru', name: 'Русский', example: 'завтра в 9' },
	{ code: 'uk', name: 'Українська', example: 'завтра о 9' },
	{ code: 'ar', name: 'العربية', example: 'غدا الساعة 9' },
	{ code: 'ja', name: '日本語', example: '明日9時' },
	{ code: 'zh', name: '中文', example: '明天9点' }
] as const;

export type ReminderLanguage = (typeof REMINDER_LANGUAGES)[number]['code'];

export function isReminderLanguage(value: unknown): value is ReminderLanguage {
	return REMINDER_LANGUAGES.some((language) => language.code === value);
}

/** The browser's languages this can read, English last if it is not among them. */
export function defaultReminderLanguages(preferred: readonly string[]): ReminderLanguage[] {
	const codes = preferred.map((tag) => tag.toLowerCase().split('-')[0]).filter(isReminderLanguage);
	return [...new Set<ReminderLanguage>([...codes, 'en'])];
}

/** chrono's tags for a time of day it only implied, and the hour we use for each. */
const CHRONO_VAGUE: Record<string, number> = {
	'casualReference/morning': VAGUE_HOURS.morning,
	'casualReference/afternoon': VAGUE_HOURS.afternoon,
	'casualReference/evening': VAGUE_HOURS.evening,
	'casualReference/tonight': VAGUE_HOURS.evening
};

type Vague = keyof typeof VAGUE_HOURS;
/** Time-of-day words a chrono locale leaves without an hour, as patterns per part of the day. */
type VagueWords = Partial<Record<Vague, RegExp>>;

// A word must not run on from another letter.
const WORD = '(?<![\\p{L}])';

/**
 * Where chrono reads the day but not the part of it ("mañana por la tarde",
 * "明天晚上", "明日の夜"), or nothing at all ("今晚"). Compounds are matched inside a
 * word only where the language builds them (Dutch "morgenavond"). Swedish and
 * Vietnamese are left out: chrono reads neither their clock times nor their
 * two-word days ("i morgon", "tối mai"), so a reading would be wrong, not partial.
 */
const VAGUE_WORDS: Partial<Record<ReminderLanguage, VagueWords>> = {
	es: {
		morning: new RegExp(`${WORD}(?:por|de) la mañana`, 'iu'),
		noon: new RegExp(`${WORD}(?:al )?mediod[ií]a`, 'iu'),
		afternoon: new RegExp(`${WORD}(?:(?:por|de) la )?tarde`, 'iu'),
		evening: new RegExp(`${WORD}(?:(?:por|de) la |esta )?noche`, 'iu')
	},
	nl: {
		morning: /ochtend|'s morgens/iu,
		noon: /middaguur/iu,
		afternoon: /middag/iu,
		evening: /avond/iu
	},
	ja: { morning: /朝|午前/u, noon: /昼|正午/u, afternoon: /午後/u, evening: /夜|晩/u },
	zh: {
		morning: /早上|上午|早晨/u,
		noon: /中午/u,
		afternoon: /下午|午后/u,
		evening: /晚上|今晚|傍晚/u
	}
};

/** The time-of-day word earliest in `text`, the longer one winning at the same place. */
function findVague(
	text: string,
	words: VagueWords
): { part: Vague; index: number; end: number } | null {
	let found: { part: Vague; index: number; end: number } | null = null;
	for (const [part, pattern] of Object.entries(words) as [Vague, RegExp][]) {
		const match = pattern.exec(text);
		if (!match) continue;
		const candidate = { part, index: match.index, end: match.index + match[0].length };
		if (
			!found ||
			candidate.index < found.index ||
			(candidate.index === found.index && candidate.end > found.end)
		) {
			found = candidate;
		}
	}
	return found;
}

function longest(results: ParsedResult[]): ParsedResult | null {
	return results.reduce<ParsedResult | null>(
		(best, result) => (!best || result.text.length > best.text.length ? result : best),
		null
	);
}

/**
 * When chrono's reading is, on this device's clock. For "in 2 weeks at 5pm" chrono notes
 * today's offset from UTC beside the parts, and its own date is an hour out once the
 * clocks change in between. An offset that was typed, or a length of time from now
 * ("in 2 hours"), is certain, and its date is right.
 */
function dateOf(start: ParsedComponents): Date {
	if (start.isCertain('timezoneOffset')) return start.date();
	const part = (name: Parameters<ParsedComponents['get']>[0]) => start.get(name) ?? 0;
	return new Date(
		part('year'),
		part('month') - 1,
		part('day'),
		part('hour'),
		part('minute'),
		part('second')
	);
}

/** chrono reads "the day after tomorrow", but only "tomorrow" without the "the". */
const DAY_AFTER_TOMORROW: Parser = {
	pattern: () => /(?<!\p{L})(?:the\s+)?day\s+after\s+tomorrow(?!\p{L})/iu,
	extract: ({ refDate }) => {
		const date = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate() + 2);
		return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
	}
};

function english(chrono: Chrono): Chrono {
	const extended = chrono.clone();
	extended.parsers.push(DAY_AFTER_TOMORROW);
	return extended;
}

export function chronoReader(chrono: Chrono, vague: VagueWords = {}): PhraseReader {
	return (text, now) => {
		const result = longest(chrono.parse(text, now, { forwardDate: true }));
		const word = result?.start.isCertain('hour') ? null : findVague(text, vague);
		if (word) {
			// The day chrono read (or today), at the hour the word means; the reading
			// covers both, so the line under the field shows what was used.
			const date = result ? dateOf(result.start) : new Date(now);
			date.setHours(VAGUE_HOURS[word.part], 0, 0, 0);
			if (!result && date < now) date.setDate(date.getDate() + 1);
			const start = Math.min(result?.index ?? word.index, word.index);
			const end = Math.max(result ? result.index + result.text.length : word.end, word.end);
			return { text: text.slice(start, end), date, timeGiven: true };
		}
		if (!result) return null;
		const date = dateOf(result.start);
		if (result.start.isCertain('hour')) {
			if (!result.start.isCertain('minute')) date.setMinutes(0);
			const ahead = date > now;
			date.setSeconds(0, 0);
			// The midnight of tonight is the one that ends the day; chrono makes it noon.
			const tags = result.tags();
			if (tags.has('casualReference/tonight') && tags.has('casualReference/midnight')) {
				date.setHours(24, 0);
			}
			// "in 30 seconds" must not be a minute already begun, which is overdue at once.
			if (ahead && date <= now) date.setMinutes(date.getMinutes() + 1);
			// "a las 9 de la noche" is 21:00: a part of the day makes a morning hour an evening one.
			const part = result.start.isCertain('meridiem') ? null : findVague(text, vague)?.part;
			if ((part === 'afternoon' || part === 'evening') && date.getHours() < 12) {
				date.setHours(date.getHours() + 12);
			}
			return { text: result.text, date, timeGiven: true };
		}
		for (const tag of result.tags()) {
			const hour = CHRONO_VAGUE[tag];
			if (hour === undefined) continue;
			date.setHours(hour, 0, 0, 0);
			return { text: result.text, date, timeGiven: true };
		}
		return { text: result.text, date, timeGiven: false };
	};
}

/** The next day that is the `day`th, today included, in a month that has one. */
function nextMonthDay(now: Date, day: number): Date {
	for (let month = now.getMonth(); ; month += 1) {
		const date = new Date(now.getFullYear(), month, day);
		if (date.getDate() === day && (month > now.getMonth() || day >= now.getDate())) return date;
	}
}

/**
 * A reader that also takes a repeat. The repeat's words are blanked out (the
 * places in the text stay put) and the rest is read for the first time; a repeat
 * with no time typed keeps the picker's.
 */
function withRepeats(read: PhraseReader, language: ReminderLanguage): Promise<PhraseReader> {
	return import('./reminderRepeatWords.js').then(
		({ endsInEvery, findRepeat, joins }) =>
			(text, now) => {
				const found = findRepeat(text, language);
				if (!found) {
					const single = read(text, now);
					// "every 2 hours" is a repeat there is none of, not one reminder in two hours.
					const before = single ? text.slice(0, text.indexOf(single.text)) : '';
					return endsInEvery(before, language) ? null : single;
				}
				const rest = `${text.slice(0, found.index)}${' '.repeat(found.end - found.index)}${text.slice(found.end)}`;
				const reading = read(rest, now, true);
				// "every month on the 15th": the 15th is the first time's day.
				const monthDay = found.monthDay === undefined ? null : nextMonthDay(now, found.monthDay);
				if (!reading) {
					return {
						text: text.slice(found.index, found.end),
						date: monthDay ?? new Date(now),
						timeGiven: false,
						repeat: found.repeat
					};
				}
				const at = rest.indexOf(reading.text);
				const start = at < 0 ? found.index : Math.min(found.index, at);
				const end = at < 0 ? found.end : Math.max(found.end, at + reading.text.length);
				// Words between the two that were not read must show as such.
				const [gapStart, gapEnd] =
					at > found.index ? [found.end, at] : [at + reading.text.length, found.index];
				const whole = at < 0 || joins(text.slice(gapStart, gapEnd), language);
				const date = new Date(reading.date);
				if (monthDay)
					date.setFullYear(monthDay.getFullYear(), monthDay.getMonth(), monthDay.getDate());
				return {
					...reading,
					date,
					text: whole
						? text.slice(start, end)
						: `${text.slice(start, gapStart).trim()} … ${text.slice(gapEnd, end).trim()}`,
					repeat: found.repeat
				};
			}
	);
}

function chronoLoader(
	load: () => Promise<{ casual: Chrono }>,
	language: ReminderLanguage,
	vague?: VagueWords
): () => Promise<PhraseReader> {
	return () => load().then((m) => withRepeats(chronoReader(m.casual, vague), language));
}

const LOADERS: Record<ReminderLanguage, () => Promise<PhraseReader>> = {
	en: chronoLoader(
		() => import('chrono-node/en').then(({ casual }) => ({ casual: english(casual) })),
		'en'
	),
	sk: () => import('./reminderPhraseSlavic.js').then((m) => withRepeats(m.slovak, 'sk')),
	cs: () => import('./reminderPhraseSlavic.js').then((m) => withRepeats(m.czech, 'cs')),
	de: chronoLoader(() => import('chrono-node/de'), 'de'),
	es: chronoLoader(() => import('chrono-node/es'), 'es', VAGUE_WORDS.es),
	fr: chronoLoader(() => import('chrono-node/fr'), 'fr'),
	it: chronoLoader(() => import('chrono-node/it'), 'it'),
	nl: chronoLoader(() => import('chrono-node/nl'), 'nl', VAGUE_WORDS.nl),
	pt: chronoLoader(() => import('chrono-node/pt'), 'pt'),
	fi: chronoLoader(() => import('chrono-node/fi'), 'fi'),
	id: chronoLoader(() => import('chrono-node/id'), 'id'),
	ru: chronoLoader(() => import('chrono-node/ru'), 'ru'),
	uk: chronoLoader(() => import('chrono-node/uk'), 'uk'),
	ar: chronoLoader(() => import('chrono-node/ar'), 'ar'),
	ja: chronoLoader(() => import('chrono-node/ja'), 'ja', VAGUE_WORDS.ja),
	zh: chronoLoader(() => import('chrono-node/zh'), 'zh', VAGUE_WORDS.zh)
};

const loaded = new Map<ReminderLanguage, Promise<PhraseReader>>();

/** The readers for `languages`, in that order. A language that fails to load is left out. */
export async function loadPhraseReaders(
	languages: readonly ReminderLanguage[]
): Promise<PhraseReader[]> {
	const readers = await Promise.all(
		languages.map((code) => {
			let reader = loaded.get(code);
			if (!reader) {
				reader = LOADERS[code]();
				loaded.set(code, reader);
				// A failed chunk load (offline before it was cached) may work next time.
				reader.catch(() => loaded.delete(code));
			}
			return reader.catch(() => null);
		})
	);
	return readers.filter((reader): reader is PhraseReader => reader !== null);
}

export interface ReminderPhrase {
	/** The part of the input that was understood. */
	text: string;
	at: number;
	/** How it repeats, when the text said; its first time is `at` or the next one after it. */
	repeat?: TypedRepeat;
}

/**
 * Read `text` with every reader and keep the reading that understood the most of it,
 * the earlier language winning a tie. A day without a time keeps `time`.
 */
export function readReminderPhrase(
	text: string,
	readers: readonly PhraseReader[],
	now: Date,
	time: { hour: number; minute: number }
): ReminderPhrase | null {
	if (!text.trim()) return null;
	let best: PhraseReading | null = null;
	for (const read of readers) {
		const reading = read(text, now);
		if (reading && (!best || reading.text.length > best.text.length)) best = reading;
	}
	if (!best) return null;
	const date = new Date(best.date);
	if (!best.timeGiven) date.setHours(time.hour, time.minute, 0, 0);
	return {
		text: best.text.trim(),
		at: date.getTime(),
		...(best.repeat ? { repeat: best.repeat } : {})
	};
}
