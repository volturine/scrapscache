// Typed reminder times: "tomorrow 9am", "v piatok večer", "in 2 hours", and
// repeats: "every monday at 9", "každý deň o 8". chrono-node reads English and its
// other languages; Slovak and Czech have our own grammar. Each language loads on
// first use, so only the ones picked in Settings reach the device's memory.
import type { Chrono, ParsedComponents, ParsedResult } from 'chrono-node';
import type { FoundRepeat, TypedRepeat } from './reminderRepeatWords.js';

/** What one language made of the text. */
export interface PhraseReading {
	/** The part of the input that was understood. */
	text: string;
	date: Date;
	/** False when only a day was given; the picker's time then stays. */
	timeGiven: boolean;
	/** The part of the day that set the time, alone or before a clock time ("večer o 8"). */
	part?: Vague;
	/** The night was named before its small hour, which comes on the morning after: "friday night at 2". */
	morningAfter?: boolean;
	/** How it repeats, when the text said. */
	repeat?: TypedRepeat;
}

/** `found` when a repeat was read already and `text` is what the rest of it says. */
export type PhraseReader = (text: string, now: Date, found?: FoundRepeat) => PhraseReading | null;

/** The hour a time-of-day word means, in every language. */
export const VAGUE_HOURS = { morning: 8, noon: 12, afternoon: 15, evening: 18, night: 18 } as const;
export type Vague = keyof typeof VAGUE_HOURS;

/** The hour meant with a part of the day: "8 večer" is 20:00, "o 1 na obed" 13:00, "2 at night" 2:00, "12 at night" midnight. */
export function hourIn(part: Vague | null | undefined, hour: number): number {
	if (part === 'night' && hour === 12) return 0;
	const later =
		(part === 'afternoon' && hour < 12) ||
		(part === 'evening' && hour < 12) ||
		(part === 'night' && hour >= 5 && hour < 12) ||
		(part === 'noon' && hour < 6);
	return later ? hour + 12 : hour;
}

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

/** chrono's tags for a time of day it only implied, and the part of the day each names. */
const CHRONO_VAGUE: Record<string, Vague> = {
	'casualReference/morning': 'morning',
	'casualReference/afternoon': 'afternoon',
	'casualReference/evening': 'evening',
	'casualReference/tonight': 'night'
};

/** Time-of-day words a chrono locale leaves without an hour, as patterns per part of the day. */
type VagueWords = Partial<Record<Vague, RegExp>>;

// A word must not run on from another letter.
const WORD = '(?<![\\p{L}])';

/**
 * Where chrono reads the day but not the part of it ("mañana por la tarde",
 * "明天晚上", "明日の夜"), leaves it out beside a clock time ("demain à 9h du soir"), or
 * reads nothing at all ("今晚"). Compounds are matched inside a
 * word only where the language builds them (Dutch "morgenavond"). Swedish and
 * Vietnamese are left out: chrono reads neither their clock times nor their
 * two-word days ("i morgon", "tối mai"), so a reading would be wrong, not partial.
 */
const VAGUE_WORDS: Partial<Record<ReminderLanguage, VagueWords>> = {
	es: {
		morning: new RegExp(`${WORD}(?:por|de) la mañana`, 'iu'),
		noon: new RegExp(`${WORD}(?:al )?mediod[ií]a`, 'iu'),
		afternoon: new RegExp(`${WORD}(?:(?:por|de) la )?tarde`, 'iu'),
		night: new RegExp(`${WORD}(?:(?:por|de) la |esta )?noche`, 'iu')
	},
	de: { morning: new RegExp(`${WORD}(?:in der )?fruh(?!\\p{L})`, 'iu') },
	fr: {
		afternoon: new RegExp(`${WORD}(?:(?:de )?l'|cet )?après-midi(?!\\p{L})`, 'iu'),
		evening: new RegExp(`${WORD}(?:(?:ce|du|le) )?soir(?!\\p{L})`, 'iu')
	},
	nl: {
		morning: /ochtend|'s morgens/iu,
		noon: /middaguur/iu,
		afternoon: /middag/iu,
		evening: /avond/iu
	},
	ja: { morning: /朝|午前/u, noon: /昼|正午/u, afternoon: /午後/u, night: /夜|晩/u },
	zh: {
		morning: /早上|上午|早晨/u,
		noon: /中午/u,
		afternoon: /下午|午后/u,
		evening: /傍晚/u,
		night: /晚上|今晚/u
	}
};

interface FoundVague {
	part: Vague;
	index: number;
	end: number;
}

/** The time-of-day word earliest in `text` that `fits`, the longer one winning at the same place. */
function findVague(
	text: string,
	words: VagueWords,
	fits: (word: FoundVague) => boolean = () => true
): FoundVague | null {
	let found: FoundVague | null = null;
	for (const [part, pattern] of Object.entries(words) as [Vague, RegExp][]) {
		for (const match of text.matchAll(new RegExp(pattern, `${pattern.flags}g`))) {
			const candidate = { part, index: match.index, end: match.index + match[0].length };
			if (!fits(candidate)) continue;
			if (
				!found ||
				candidate.index < found.index ||
				(candidate.index === found.index && candidate.end > found.end)
			) {
				found = candidate;
			}
			break;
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

/** The night, not midnight, in the languages where chrono takes it for the evening: "friday night", "domani notte". */
const NIGHT =
	/(?<!mid)night|(?<!mezza)notte|(?<!meia[-\s])noite|(?<!media)noche|(?<!mitter)nachts?|(?<!keski)yö(?:llä|nä)?|(?<!tengah\s)malam|(?<!منتصف ال)ليل[اة]?|(?<!傍)晚上?|[今明]夜|晩/iu;

/** The part of the day chrono read without an hour of its own. */
function chronoVague(result: ParsedResult): Vague | undefined {
	const tag = [...result.tags()].find((name) => name in CHRONO_VAGUE);
	if (tag === undefined) return undefined;
	return NIGHT.test(result.text) ? 'night' : CHRONO_VAGUE[tag];
}

function dayNamed({ start }: ParsedResult): boolean {
	return (['day', 'weekday', 'month'] as const).some((part) => start.isCertain(part));
}

/** "pm" typed with the hour, as chrono takes it. */
const PM = /\d\s*(?:pm?|م)(?!\p{L})/iu;

/**
 * The hour typed before or after the night: chrono makes `read`, an afternoon hour, of
 * "tomorrow night at 2". `leads` when the night is the day's own: "night at 2", not "2 at night".
 */
function nightHour(
	parse: (text: string) => ParsedResult[],
	before: string,
	after: string,
	read: number
): { hour: number; leads: boolean } {
	const timeIn = (text: string) => parse(text).find(({ start }) => start.isCertain('hour'));
	if (read < 12 || read > 16) return { hour: read, leads: !!timeIn(after) };
	const typed = timeIn(`${before} ${after}`);
	// With the night gone a lone number is no time: "tonight 12". In "nov 5 night 12" the 5 is the day.
	const numbers = `${after} ${before}`.match(/(?<!\d)\d{1,2}(?!\d)/g) ?? [];
	const hour = typed
		? dateOf(typed.start).getHours()
		: numbers.map(Number).find((number) => number % 12 === read % 12);
	return { hour: hour ?? read, leads: !!after.trim() };
}

/** What chrono read, as far as it goes in the text; `day` when that was read apart from the time. */
interface Read {
	result: ParsedResult;
	day?: ParsedResult;
	index: number;
	end: number;
}

/**
 * The day and the clock time chrono leaves apart when a part of the day or a small word
 * stands between them: "明日の夜9時半", "viernes por la tarde a las 4:30", "mañana, a las 9:30".
 */
function dayWithTime(
	parse: (text: string) => ParsedResult[],
	text: string,
	whole: ParsedResult[],
	vague: VagueWords,
	joins: (gap: string) => boolean
): Read | null {
	const rest = Object.values(vague).reduce(
		(left, word) =>
			left.replace(new RegExp(word, `${word.flags}g`), (found) => ' '.repeat(found.length)),
		text
	);
	// As typed too: with its word gone, "9:30 früh am Freitag" would be 9:30 a.m.
	// The "mañana" of "a las 9 de la mañana" is no tomorrow.
	const typed = whole.filter(({ index, text: { length } }) =>
		rest.slice(index, index + length).trim()
	);
	for (const results of rest === text ? [whole] : [parse(rest), typed]) {
		for (const [i, result] of results.entries()) {
			const end = result.index + result.text.length;
			const timed = result.start.isCertain('hour');
			if (timed && dayNamed(result)) return { result, index: result.index, end };
			const next = results[i + 1];
			if (
				next &&
				dayNamed(result) === !timed &&
				dayNamed(next) === timed &&
				next.start.isCertain('hour') === !timed &&
				joins(rest.slice(end, next.index))
			) {
				const [day, clock] = timed ? [next, result] : [result, next];
				return { result: clock, day, index: result.index, end: next.index + next.text.length };
			}
		}
	}
	return null;
}

/** The hour a lone number names when it is all there is before `index` or after `end`: "every night 9". */
export function loneHour(
	text: string,
	index: number,
	end: number
): { hour: number; index: number; end: number } | null {
	const after = /^(\s*)(\d{1,2})[\s.,!?]*$/.exec(text.slice(end));
	const match = after ?? /^(\s*)(\d{1,2})\s*$/.exec(text.slice(0, index));
	if (!match || Number(match[2]) > 23) return null;
	const from = (after ? end : 0) + match[1].length;
	return { hour: Number(match[2]), index: from, end: from + match[2].length };
}

/** The day after tomorrow where chrono has no word for it, or takes "pasado mañana" for "mañana". */
const DAY_AFTER_TOMORROW: Partial<Record<ReminderLanguage, RegExp>> = {
	// chrono reads "the day after tomorrow", but only "tomorrow" without the "the".
	en: /(?<!\p{L})(?:the\s+)?day\s+after\s+tomorrow(?!\p{L})/iu,
	es: /(?<!\p{L})pasado\s+mañana(?!\p{L})/iu,
	fr: /(?<!\p{L})après[-\s]demain(?!\p{L})/iu,
	// "overmorgenavond" is written as one word.
	nl: /(?<!\p{L})overmorgen/iu,
	pt: /(?<!\p{L})depois\s+de\s+amanhã(?!\p{L})/iu,
	ja: /(?<!明)明後日|(?<!し)あさって/u,
	zh: /(?<!大)(?:后天|後天)/u
};

function withDayAfterTomorrow(chrono: Chrono, pattern: RegExp): Chrono {
	const extended = chrono.clone();
	extended.parsers.push({
		pattern: () => pattern,
		extract: ({ refDate }) => {
			const date = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate() + 2);
			return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
		}
	});
	return extended;
}

export function chronoReader(
	chrono: Chrono,
	joins: (gap: string) => boolean,
	vague: VagueWords = {}
): PhraseReader {
	return (input, now, found) => {
		// chrono knows "п'ятницю" by the plain apostrophe only, and takes the "fr" of "früh" for Friday.
		const text = input.replace(/[’ʼ]/g, "'").replace(/(?<=fr)ü(?=h)/giu, 'u');
		const parse = (part: string) => chrono.parse(part, now, { forwardDate: true });
		const results = parse(text);
		const best = longest(results);
		let read: Read | null = best && {
			result: best,
			index: best.index,
			end: best.index + best.text.length
		};
		if (read && !(dayNamed(read.result) && read.result.start.isCertain('hour'))) {
			const whole = dayWithTime(parse, text, results, vague, joins);
			if (whole && whole.end - whole.index >= read.end - read.index) read = whole;
		}
		const result = read?.result;
		const dayGiven = !!read?.day || (!!result && dayNamed(result));
		const date = result ? dateOf(result.start) : new Date(now);
		if (read?.day) {
			const day = dateOf(read.day.start);
			date.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
		}
		/**
		 * The time on the day named, or the next one it comes on. `nightOfDay` when the night is
		 * the named day's own: its 2:00 is on the morning after.
		 */
		const setTime = (hour: number, minute: number, part: Vague, nightOfDay: boolean) => {
			const small = part === 'night' && hour < 5;
			const isToday = (day: Date) => day.toDateString() === now.toDateString();
			const on = (day: Date, later: boolean) =>
				new Date(day.getFullYear(), day.getMonth(), day.getDate() + Number(later), hour, minute);
			// Today's "2 at night" is the coming one.
			const moment = (day: Date) =>
				on(day, small && nightOfDay && !(isToday(day) && on(day, false) > now));
			// chrono moves "friday" a week on when the hour it read is gone. The one meant may not be.
			const named = read?.day ?? result;
			const nearest = dayGiven && named && chrono.parse(named.text, now)[0];
			let at = moment(nearest ? dateOf(nearest.start) : dayGiven ? date : now);
			if (at <= now) at = dayGiven ? moment(date) : on(now, true);
			if (at <= now && small && isToday(at)) at = on(at, true);
			date.setTime(at.getTime());
		};

		if (read && result?.start.isCertain('hour')) {
			if (!result.start.isCertain('minute')) date.setMinutes(0);
			const ahead = date > now;
			date.setSeconds(0, 0);
			// "in 30 seconds" must not be a minute already begun, which is overdue at once.
			if (ahead && date <= now) date.setMinutes(date.getMinutes() + 1);
			// "a las 9 de la noche" is 21:00: a part of the day makes a morning hour an evening one.
			// Beside a day and its time, only a word that belongs to them does: not "demain à 9h, dîner le soir".
			const { index, end } = read;
			const word = findVague(text, vague, (at) =>
				at.end <= index
					? !dayGiven || joins(text.slice(at.end, index))
					: at.index < end || joins(text.slice(end, at.index))
			);
			const phrase = text.slice(Math.min(index, word?.index ?? index), end);
			const night = NIGHT.exec(phrase) ?? vague.night?.exec(phrase);
			const part = night ? 'night' : (found?.part ?? word?.part);
			let nightOfDay = false;
			if (part) {
				const [before, after] = night
					? [phrase.slice(0, night.index), phrase.slice(night.index + night[0].length)]
					: [phrase, ''];
				const hour = date.getHours();
				const typed = nightHour(parse, before, after, hour);
				nightOfDay = part === 'night' && typed.leads;
				// What was said stands: "2pm", "5 at night". A certain afternoon hour alone may be
				// chrono's own doing, and Chinese has "12点" for a certain noon in any part of the day.
				const said = result.start.isCertain('meridiem') && (hour < 12 || PM.test(phrase));
				setTime(said ? hour : hourIn(part, typed.hour), date.getMinutes(), part, nightOfDay);
			}
			return {
				text: input.slice(read.index, read.end),
				date,
				timeGiven: true,
				part: chronoVague(result),
				morningAfter: nightOfDay && date.getHours() < 5
			};
		}

		// The day chrono read (or today), at the hour the word means; the reading
		// covers both, so the line under the field shows what was used.
		const word = findVague(text, vague);
		const index = Math.min(read?.index ?? text.length, word?.index ?? text.length);
		const end = Math.max(read?.end ?? 0, word?.end ?? 0);
		const named = word?.part ?? (result && chronoVague(result));
		const part = named ?? found?.part;
		const seen = index < end ? { index, end } : found;
		const lone = part && seen ? loneHour(text, seen.index, seen.end) : null;
		if (part && lone) {
			setTime(hourIn(part, lone.hour), 0, part, named === 'night');
			const phrase = input.slice(Math.min(index, lone.index), Math.max(end, lone.end));
			const morningAfter = named === 'night' && date.getHours() < 5;
			return { text: phrase, date, timeGiven: true, part: named, morningAfter };
		}
		if (index >= end) return null;
		const phrase = input.slice(index, end);
		if (!named) return { text: phrase, date, timeGiven: false };
		date.setHours(VAGUE_HOURS[named], 0, 0, 0);
		if (!result && date < now) date.setDate(date.getDate() + 1);
		return { text: phrase, date, timeGiven: true, part: named };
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
				const { part } = found;
				const readFrom = (from: number) => {
					const rest = `${text.slice(0, found.index)}${' '.repeat(from - found.index)}${text.slice(from)}`;
					const reading = read(rest, now, found);
					// "every morning and evening": there is one time a day, and the first part named has it.
					if (!reading || (part && reading.part && VAGUE_HOURS[reading.part] !== VAGUE_HOURS[part]))
						return null;
					const index = rest.indexOf(reading.text);
					return { ...reading, index, end: index + reading.text.length };
				};
				const reading = readFrom(found.end);
				// "every night 10", "8 každý večer": a lone number is the hour only beside its part of the day.
				const beside =
					found.partIndex !== undefined && !reading?.timeGiven ? readFrom(found.partIndex) : null;
				const clock = beside?.timeGiven ? beside : null;
				const index = Math.min(found.index, clock?.index ?? found.index);
				const end = Math.max(found.end, clock?.end ?? found.end);

				const date = new Date(reading?.date ?? now);
				if (clock) date.setHours(clock.date.getHours(), clock.date.getMinutes(), 0, 0);
				else if (part && !reading?.timeGiven) date.setHours(VAGUE_HOURS[part], 0, 0, 0);
				// "every month on the 15th": the 15th is the first time's day.
				if (found.monthDay !== undefined) {
					const day = nextMonthDay(now, found.monthDay);
					date.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
				}
				const { weekdays } = found.repeat;
				const repeat =
					reading?.morningAfter && weekdays
						? {
								...found.repeat,
								weekdays: weekdays.map((day) => (day + 1) % 7).sort((a, b) => a - b)
							}
						: found.repeat;
				let phrase = text.slice(index, end);
				if (reading) {
					// Words between the two that were not read must show as such.
					const [gapStart, gapEnd] =
						reading.index > index ? [end, reading.index] : [reading.end, index];
					const last = Math.max(end, reading.end);
					const first = Math.min(index, reading.index);
					phrase = joins(text.slice(gapStart, gapEnd), language)
						? text.slice(first, last)
						: `${text.slice(first, gapStart).trim()} … ${text.slice(gapEnd, last).trim()}`;
				}
				return {
					date,
					timeGiven: !!reading?.timeGiven || part !== undefined,
					text: phrase,
					repeat
				};
			}
	);
}

function chronoLoader(
	load: () => Promise<{ casual: Chrono }>,
	language: ReminderLanguage,
	vague?: VagueWords
): () => Promise<PhraseReader> {
	const dayAfter = DAY_AFTER_TOMORROW[language];
	return async () => {
		const [{ casual }, { joins }] = await Promise.all([load(), import('./reminderRepeatWords.js')]);
		return withRepeats(
			chronoReader(
				dayAfter ? withDayAfterTomorrow(casual, dayAfter) : casual,
				(gap) => joins(gap, language),
				vague
			),
			language
		);
	};
}

const LOADERS: Record<ReminderLanguage, () => Promise<PhraseReader>> = {
	en: chronoLoader(() => import('chrono-node/en'), 'en'),
	sk: () => import('./reminderPhraseSlavic.js').then((m) => withRepeats(m.slovak, 'sk')),
	cs: () => import('./reminderPhraseSlavic.js').then((m) => withRepeats(m.czech, 'cs')),
	de: chronoLoader(() => import('chrono-node/de'), 'de', VAGUE_WORDS.de),
	es: chronoLoader(() => import('chrono-node/es'), 'es', VAGUE_WORDS.es),
	fr: chronoLoader(() => import('chrono-node/fr'), 'fr', VAGUE_WORDS.fr),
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
