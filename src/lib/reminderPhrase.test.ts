import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	defaultReminderLanguages,
	loadPhraseReaders,
	readReminderPhrase,
	type ReminderLanguage
} from './reminderPhrase.js';

// Wednesday 21 October 2026, 11:15 local time. The picker's wheels show 12:00.
const NOW = new Date(2026, 9, 21, 11, 15);
const WHEELS = { hour: 12, minute: 0 };

async function reader(...languages: ReminderLanguage[]) {
	const readers = await loadPhraseReaders(languages);
	return (text: string) => {
		const phrase = readReminderPhrase(text, readers, NOW, WHEELS);
		return phrase && { text: phrase.text, at: new Date(phrase.at) };
	};
}

function at(month: number, day: number, hour: number, minute = 0, year = 2026) {
	return new Date(year, month - 1, day, hour, minute);
}

describe('English', async () => {
	const read = await reader('en');

	it.each([
		['tomorrow 9am', at(10, 22, 9)],
		['fri 14:30', at(10, 23, 14, 30)],
		['in 2 hours', at(10, 21, 13, 15)],
		['in 30 min', at(10, 21, 11, 45)],
		['tomorrow morning', at(10, 22, 8)],
		['friday evening', at(10, 23, 18)],
		['tonight', at(10, 21, 18)],
		['tonight at midnight', at(10, 22, 0)],
		['the day after tomorrow', at(10, 23, 12)],
		['noon', at(10, 21, 12)]
	])('reads "%s"', (text, expected) => {
		expect(read(text)?.at).toEqual(expected);
	});

	it('reads "day after tomorrow" without its "the", as typed', () => {
		expect(read('call mum day after tomorrow at 9')).toEqual({
			text: 'day after tomorrow at 9',
			at: at(10, 23, 9)
		});
	});

	it('does not take seconds for a minute already begun', () => {
		expect(read('in 30 seconds')?.at).toEqual(at(10, 21, 11, 16));
	});

	it('keeps the picked time when only a day is typed', () => {
		expect(read('friday')?.at).toEqual(at(10, 23, 12));
		expect(read('in 2 days')?.at).toEqual(at(10, 23, 12));
	});

	it('finds the time inside a sentence and says which part it read', () => {
		expect(read('call mum tomorrow at 3pm please')).toEqual({
			text: 'tomorrow at 3pm',
			at: at(10, 22, 15)
		});
	});

	it('reads nothing from words without a time', () => {
		expect(read('when I get home')).toBeNull();
		expect(read('   ')).toBeNull();
	});
});

describe('Slovak', async () => {
	const read = await reader('sk');

	it.each([
		['zajtra o 9', at(10, 22, 9)],
		['zajtra o 9:30', at(10, 22, 9, 30)],
		['v piatok večer', at(10, 23, 18)],
		['vo štvrtok ráno', at(10, 22, 8)],
		['pozajtra na obed', at(10, 23, 12)],
		['dnes poobede', at(10, 21, 15)],
		['o 14:30', at(10, 21, 14, 30)],
		['o 8 večer', at(10, 21, 20)],
		['za 2 hodiny', at(10, 21, 13, 15)],
		['za hodinu', at(10, 21, 12, 15)],
		['za pol hodiny', at(10, 21, 11, 45)],
		['za 10 minút', at(10, 21, 11, 25)],
		['za 2 dni o 9', at(10, 23, 9)],
		['23. 10. o 14:30', at(10, 23, 14, 30)],
		['23.10.2027 o 7', at(10, 23, 7, 0, 2027)],
		['24. októbra o 9', at(10, 24, 9)],
		['ZAJTRA VECER', at(10, 22, 18)],
		['zajtra ráno o 7', at(10, 22, 7)],
		['zajtra večer o 8', at(10, 22, 20)],
		['v sobotu ráno o 10', at(10, 24, 10)],
		['večer 8', at(10, 21, 20)],
		['poobede o 3', at(10, 21, 15)],
		['za 2h', at(10, 21, 13, 15)],
		['za 30min', at(10, 21, 11, 45)],
		['o 2 hodiny', at(10, 21, 13, 15)],
		['o 5 minút', at(10, 21, 11, 20)],
		['o 2 hod', at(10, 22, 2)],
		['dneska o 14', at(10, 21, 14)],
		['dnes o 4 večer', at(10, 21, 16)],
		['dnes večer o 3', at(10, 21, 15)],
		['5.6.14:30', at(6, 5, 14, 30, 2027)],
		['23.10.o 9', at(10, 23, 9)],
		// A day or a part of the day beside it, on either side, makes it a clock time.
		['zajtra o 7 hodín', at(10, 22, 7)],
		['o 7 hodín zajtra', at(10, 22, 7)],
		['o 7 hodín, zajtra', at(10, 22, 7)],
		['o 7 hodín ráno', at(10, 22, 7)],
		['ráno o 7 hodín', at(10, 22, 7)],
		['o 8 hodín večer', at(10, 21, 20)],
		['večer o 8 hodín', at(10, 21, 20)],
		['o 8 hodín v pondelok', at(10, 26, 8)],
		['o 8 hodín 23. 10.', at(10, 23, 8)],
		// An hour or half of one is no clock time, whatever stands beside it.
		['o hodinu zajtra', at(10, 21, 12, 15)],
		['o pol hodiny večer', at(10, 21, 11, 45)],
		['za 2 mesiace o 9', at(12, 21, 9)],
		['za rok', at(10, 21, 12, 0, 2027)],
		['budúci týždeň v utorok o 9', at(10, 27, 9)],
		['v piatok budúci týždeň', at(10, 30, 12)],
		['10.12.26', at(12, 10, 12)],
		['5.12 o 9', at(12, 5, 9)],
		['5.12', at(10, 22, 5, 12)]
	])('reads "%s"', (text, expected) => {
		expect(read(text)?.at).toEqual(expected);
	});

	it('reads the word for hours with the clock time it belongs to', () => {
		expect(read('o 8 hodín v pondelok')?.text).toBe('o 8 hodín v pondelok');
		expect(read('zajtra o 7 hodín')?.text).toBe('zajtra o 7 hodín');
		// Alone, a number of hours is a length of time and no clock time.
		expect(read('trvá to 2 hodiny')).toBeNull();
	});

	it('reads a long text pasted into the field', () => {
		expect(read('o 2 hodiny '.repeat(5000))?.at).toEqual(at(10, 21, 13, 15));
	});

	it('moves a time already gone today to tomorrow', () => {
		expect(read('o 9')?.at).toEqual(at(10, 22, 9));
		expect(read('ráno')?.at).toEqual(at(10, 22, 8));
	});

	it('keeps the picked time when only a day is typed', () => {
		expect(read('v piatok')?.at).toEqual(at(10, 23, 12));
		expect(read('budúci týždeň')?.at).toEqual(at(10, 28, 12));
		expect(read('23. októbra')?.at).toEqual(at(10, 23, 12));
	});

	it('takes the same weekday as a week on, and "budúci" as next week', () => {
		expect(read('v stredu')?.at).toEqual(at(10, 28, 12));
		expect(read('budúci piatok')?.at).toEqual(at(10, 30, 12));
		expect(read('budúci pondelok')?.at).toEqual(at(10, 26, 12));
	});

	it('puts a day and month already gone this year into next year', () => {
		expect(read('1. 2.')?.at).toEqual(at(2, 1, 12, 0, 2027));
	});

	it('finds the time inside a sentence and says which part it read', () => {
		expect(read('pripomeň mi zajtra o 9 zavolať mame')).toEqual({
			text: 'zajtra o 9',
			at: at(10, 22, 9)
		});
	});

	it('reads nothing from words without a time, a bare number or an impossible date', () => {
		expect(read('keď prídem domov')).toBeNull();
		expect(read('9')).toBeNull();
		expect(read('31. 2.')).toBeNull();
		// Nor is the start of a longer word a day.
		expect(read('kúpiť dnešné noviny')).toBeNull();
		expect(read('pozajtrajší obed s mamou')?.text).toBe('obed');
		expect(read('5.6.2027abc')).toBeNull();
		// A number word it does not know is no number: never "one minute" by default.
		expect(read('za dvadsať minút')).toBeNull();
		expect(read('za tridsať hodín')).toBeNull();
		// Nor is the number of a length it cannot read a clock time.
		expect(read('za 2 storočia o 9')).toBeNull();
	});
});

describe('Czech', async () => {
	const read = await reader('cs');

	it.each([
		['zítra v 9', at(10, 22, 9)],
		['v pátek odpoledne', at(10, 23, 15)],
		['ve čtvrtek v poledne', at(10, 22, 12)],
		['pozítří ráno', at(10, 23, 8)],
		['za půl hodiny', at(10, 21, 11, 45)],
		['ve středu', at(10, 28, 12)],
		['příští týden', at(10, 28, 12)],
		['večer v 8', at(10, 21, 20)],
		['za dva měsíce v 9', at(12, 21, 9)],
		['24. října ve 13:15', at(10, 24, 13, 15)],
		['dnešní večer', at(10, 21, 18)],
		['5. led.', at(1, 5, 12, 0, 2027)],
		['5. led 2027', at(1, 5, 12, 0, 2027)],
		['24. pro', at(12, 24, 12)],
		['24. pro 2026', at(12, 24, 12)],
		['24 pro 2026 v 9', at(12, 24, 9)],
		['24. pro 9', at(12, 24, 9)],
		['5 led 2027', at(1, 5, 12, 0, 2027)],
		['24 pro v 9', at(12, 24, 9)],
		['24 pro 14:30', at(12, 24, 14, 30)],
		['24 pro večer', at(12, 24, 18)],
		['5 led v 9', at(1, 5, 9, 0, 2027)],
		['24. pro v 9', at(12, 24, 9)],
		['24. pro 14:30', at(12, 24, 14, 30)],
		['24. pro večer', at(12, 24, 18)],
		['zítra 9 pro mámu', at(10, 22, 9)]
	])('reads "%s"', (text, expected) => {
		expect(read(text)?.at).toEqual(expected);
	});

	it('takes "pro" and "led" for the words they are, not for months', () => {
		expect(read('koupit 2 pro mámu')).toBeNull();
		expect(read('koupit 2. pro mámu')).toBeNull();
		expect(read('5. pro 9 lidí')).toBeNull();
		expect(read('5. pro 9 hostů')).toBeNull();
		expect(read('5 led')).toBeNull();
	});
});

describe('several languages', async () => {
	const read = await reader('sk', 'en');

	it('keeps the reading that understood the most', () => {
		expect(read('tomorrow 9am')?.at).toEqual(at(10, 22, 9));
		expect(read('zajtra o 9')?.at).toEqual(at(10, 22, 9));
		// English reads the month first; the earlier language wins a tie.
		expect(read('10.12.26')?.at).toEqual(at(12, 10, 12));
	});

	it.each([
		['de', 'morgen um 9'],
		['fr', 'demain à 9h'],
		['es', 'mañana a las 9'],
		['ja', '明日9時']
	] as const)('loads %s on demand', async (language, text) => {
		const other = await reader(language);
		expect(other(text)?.at).toEqual(at(10, 22, 9));
	});
});

describe('a time past a clock change', () => {
	beforeEach(() => vi.stubEnv('TZ', 'Europe/Bratislava'));
	afterEach(() => vi.unstubAllEnvs());

	it.each([
		['en', 'in 2 weeks at 5pm', [2026, 10, 4, 17, 0]],
		['en', 'in 5 days at 9', [2026, 9, 26, 9, 0]],
		['en', 'in 2 months at 9', [2026, 11, 21, 9, 0]],
		['de', 'in 2 Wochen um 17 Uhr', [2026, 10, 4, 17, 0]]
	] as const)('%s reads "%s" on that day’s clock', async (language, text, parts) => {
		const read = await reader(language);
		const date = read(text)!.at;
		expect([
			date.getFullYear(),
			date.getMonth(),
			date.getDate(),
			date.getHours(),
			date.getMinutes()
		]).toEqual(parts);
	});

	it('keeps a zone that was typed', async () => {
		expect((await reader('en'))('tomorrow 5pm UTC')?.at.toISOString()).toBe(
			'2026-10-22T17:00:00.000Z'
		);
	});
});

describe('time-of-day words in every language', () => {
	it.each([
		['en', 'tomorrow evening', at(10, 22, 18)],
		['de', 'morgen abend', at(10, 22, 18)],
		['de', 'morgen früh', at(10, 22, 8)],
		['fr', 'demain soir', at(10, 22, 18)],
		['it', 'domani sera', at(10, 22, 18)],
		['pt', 'amanhã à noite', at(10, 22, 18)],
		['fi', 'huomenna illalla', at(10, 22, 18)],
		['id', 'besok malam', at(10, 22, 18)],
		['ru', 'завтра вечером', at(10, 22, 18)],
		['uk', 'завтра ввечері', at(10, 22, 18)],
		['uk', 'у п’ятницю ввечері', at(10, 23, 18)],
		['ar', 'غدا مساء', at(10, 22, 18)],
		['es', 'mañana por la tarde', at(10, 22, 15)],
		['es', 'mañana por la mañana', at(10, 22, 8)],
		['es', 'mañana', at(10, 22, 12)],
		['nl', 'morgenavond', at(10, 22, 18)],
		['nl', "morgen 's ochtends", at(10, 22, 8)],
		['ja', '明日の夜', at(10, 22, 18)],
		['ja', '明日の朝', at(10, 22, 8)],
		['ja', '今夜', at(10, 21, 18)],
		['zh', '明天晚上', at(10, 22, 18)],
		['zh', '明天下午', at(10, 22, 15)],
		['zh', '今晚', at(10, 21, 18)]
	] as const)('%s reads "%s"', async (language, text, expected) => {
		const read = await reader(language);
		const phrase = read(text);
		expect(phrase?.at).toEqual(expected);
		// What was used is what the line under the field shows.
		expect(phrase?.text).toBe(text);
	});

	it.each([
		['es', 'pasado mañana a las 9'],
		['fr', 'après-demain à 9h'],
		['nl', 'overmorgen om 9 uur'],
		['pt', 'depois de amanhã às 9'],
		['ja', '明後日9時'],
		['zh', '后天的9点']
	] as const)('%s reads the day after tomorrow in "%s"', async (language, text) => {
		expect((await reader(language))(text)).toEqual({ text, at: at(10, 23, 9) });
	});

	it.each([
		['zh', '大后天'],
		['zh', '大后天开会'],
		['ja', 'しあさって'],
		['ja', '明明後日']
	] as const)('%s does not take "%s", three days ahead, for two', async (language, text) => {
		expect((await reader(language))(text)).toBeNull();
	});

	it.each([
		['fr', 'demain à 9h préparer la soirée', 'demain à 9h', at(10, 22, 9)],
		['fr', 'réunion demain à 9h, dîner le soir', 'demain à 9h', at(10, 22, 9)],
		['fr', "demain à 9h courses pour l'après-midi", 'demain à 9h', at(10, 22, 9)],
		['fr', 'photos du soir, envoyer demain à 9h', 'demain à 9h', at(10, 22, 9)],
		['fr', 'tous les jours à 9h préparer la soirée', 'tous les jours à 9h', at(10, 22, 9)],
		['es', 'mañana a las 9 comprar para la noche', 'mañana a las 9', at(10, 22, 9)],
		['fr', 'soirée demain à 9h du soir', 'demain à 9h', at(10, 22, 21)],
		['fr', 'demain soir à 9h', 'demain soir à 9h', at(10, 22, 21)]
	] as const)(
		'%s moves the time in "%s" only by a part of the day beside it',
		async (language, text, read, expected) => {
			expect((await reader(language))(text)).toEqual({ text: read, at: expected });
		}
	);

	it('keeps a clock time over the part of the day', async () => {
		expect((await reader('zh'))('明天上午9点')?.at).toEqual(at(10, 22, 9));
		expect((await reader('es'))('mañana a las 9 de la noche')?.at).toEqual(at(10, 22, 21));
		expect((await reader('es'))('a las 9 de la noche')?.at).toEqual(at(10, 21, 21));
		expect((await reader('es'))('a las 11:30 de la mañana')?.at).toEqual(at(10, 21, 11, 30));
		expect((await reader('es'))('hoy a las 2 de la noche')?.at).toEqual(at(10, 22, 2));
		expect((await reader('de'))('früh um 9')?.at).toEqual(at(10, 22, 9));
		expect((await reader('fr'))('aujourd’hui à 9h du soir')?.at).toEqual(at(10, 21, 21));
		expect((await reader('nl'))('vanavond om 4 uur')?.at).toEqual(at(10, 21, 16));
	});

	it.each([
		['ja', '明日の夜9時半', '明日の夜9時半', at(10, 22, 21, 30)],
		['ja', '明日の夜9時', '明日の夜9時', at(10, 22, 21)],
		['ja', '明後日の夜9時', '明後日の夜9時', at(10, 23, 21)],
		['es', 'mañana, a las 9:30 de la noche', 'mañana, a las 9:30', at(10, 22, 21, 30)],
		['es', 'a las 9 de la noche, mañana', 'las 9 de la noche, mañana', at(10, 22, 21)],
		[
			'es',
			'viernes por la tarde a las 4:30',
			'viernes por la tarde a las 4:30',
			at(10, 23, 16, 30)
		],
		['zh', '明天晚上的9点半', '明天晚上的9点半', at(10, 22, 21, 30)],
		['nl', 'vrijdagavond om 9:30', 'vrijdagavond om 9:30', at(10, 23, 21, 30)]
	] as const)(
		'%s keeps the day named apart from the time in "%s"',
		async (language, text, read, expected) => {
			expect((await reader(language))(text)).toEqual({ text: read, at: expected });
		}
	);

	// The small hours of a day's night are on the morning after it.
	it.each([
		['en', 'tonight 2', at(10, 22, 2)],
		['en', 'tomorrow night 2', at(10, 23, 2)],
		['en', 'friday night 2', at(10, 24, 2)],
		['en', '2 friday night', at(10, 24, 2)],
		['it', 'domani notte 2', at(10, 23, 2)],
		['es', 'mañana por la noche 2', at(10, 23, 2)],
		['es', 'mañana por la noche a las 2', at(10, 23, 2)],
		['ja', '明日の夜2時', at(10, 23, 2)],
		// chrono makes these afternoon hours.
		['en', 'tonight at 2', at(10, 22, 2)],
		['en', 'tomorrow night at 2', at(10, 23, 2)],
		['en', 'tomorrow night 2:30', at(10, 23, 2, 30)],
		['en', 'tomorrow night at 2pm', at(10, 22, 14)],
		['en', 'tomorrow night at 14:30', at(10, 22, 14, 30)],
		['en', 'tomorrow night at 12:30pm', at(10, 22, 12, 30)],
		['en', 'tomorrow night at 12', at(10, 23, 0)],
		// "am" says no more than the night does.
		['en', 'friday night at 2am', at(10, 24, 2)],
		['en', 'tonight at 12am', at(10, 22, 0)],
		['es', 'viernes por la noche a las 2am', at(10, 24, 2)],
		['en', 'friday at 2am', at(10, 23, 2)],
		['en', 'tomorrow at 5 at night', at(10, 22, 5)],
		['en', 'tonight 12', at(10, 22, 0)],
		['en', 'friday night at midnight', at(10, 24, 0)],
		// The 5 is the day, not the hour.
		['en', 'nov 5 night 12', at(11, 6, 0)],
		['en', '23 october night 12', at(10, 24, 0)],
		['en', '12 night nov 5', at(11, 6, 0)],
		['es', '5 de noviembre noche 12', at(11, 6, 0)],
		['it', '5 novembre notte 12', at(11, 6, 0)],
		['it', 'domani notte alle 2', at(10, 23, 2)],
		['pt', 'amanhã à noite às 2', at(10, 23, 2)],
		['fi', 'huomenna yöllä klo 2', at(10, 23, 2)],
		['id', 'besok malam jam 2', at(10, 23, 2)],
		['ar', 'غدا ليلا الساعة 2', at(10, 23, 2)],
		['es', 'mañana noche a las 2', at(10, 23, 2)],
		['de', 'morgen Nacht um 2', at(10, 23, 2)],
		['ja', '今夜2時', at(10, 22, 2)],
		['zh', '明天晚上2点', at(10, 23, 2)]
	] as const)('%s reads the night hour in "%s"', async (language, text, expected) => {
		expect((await reader(language))(text)).toEqual({ text, at: expected });
	});

	// chrono moves the day on when the afternoon hour it makes of the night's is gone.
	it.each([
		['en', 'friday night at 2:30', at(10, 24, 2, 30)],
		['en', 'friday night at 2am', at(10, 24, 2)],
		['en', 'oct 23 night at 2:30', at(10, 24, 2, 30)],
		['es', 'viernes por la noche a las 9', at(10, 23, 21)],
		['en', 'next friday night at 2:30', at(10, 31, 2, 30)],
		['en', 'friday night at 2pm', at(10, 30, 14)],
		['en', 'friday night at 7', at(10, 30, 19)]
	] as const)(
		'%s takes the coming night for "%s" on its evening',
		async (language, text, expected) => {
			const friday = new Date(2026, 9, 23, 19, 15);
			const phrase = readReminderPhrase(text, await loadPhraseReaders([language]), friday, WHEELS);
			expect(new Date(phrase!.at)).toEqual(expected);
		}
	);

	it('keeps the day of a small hour that is itself at night', async () => {
		const read = await reader('es');
		expect(read('mañana a las 2 de la noche')?.at).toEqual(at(10, 22, 2));
		expect(read('a las 2 de la noche, mañana')?.at).toEqual(at(10, 22, 2));
	});

	it.each([
		['tonight 9', at(10, 21, 21)],
		['tomorrow night 9', at(10, 22, 21)],
		['7 tomorrow morning', at(10, 22, 7)]
	])('takes the lone number in "%s" for the hour', async (text, expected) => {
		expect((await reader('en'))(text)).toEqual({ text, at: expected });
	});
});

describe('defaultReminderLanguages', () => {
	it("starts from the browser's languages and adds English", () => {
		expect(defaultReminderLanguages(['sk-SK', 'cs', 'en-US'])).toEqual(['sk', 'cs', 'en']);
		expect(defaultReminderLanguages(['fr-FR'])).toEqual(['fr', 'en']);
		expect(defaultReminderLanguages(['hu-HU'])).toEqual(['en']);
		expect(defaultReminderLanguages([])).toEqual(['en']);
	});
});
