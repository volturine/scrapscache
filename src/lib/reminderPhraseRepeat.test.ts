import { describe, expect, it } from 'vitest';
import { firstRepeatTime, localTimeZone } from '#lib/model/index.js';
import { loadPhraseReaders, readReminderPhrase, type ReminderLanguage } from './reminderPhrase.js';
import type { TypedRepeat } from './reminderRepeatWords.js';

// Wednesday 21 October 2026, 11:15 local time. The picker's wheels show 12:00.
const NOW = new Date(2026, 9, 21, 11, 15);
const WHEELS = { hour: 12, minute: 0 };

function at(month: number, day: number, hour: number, minute = 0) {
	return new Date(2026, month - 1, day, hour, minute);
}

async function reader(...languages: ReminderLanguage[]) {
	const readers = await loadPhraseReaders(languages);
	return (text: string) => {
		const phrase = readReminderPhrase(text, readers, NOW, WHEELS);
		if (!phrase) return null;
		// The first time is the one the picker saves: a time gone moves on to the next.
		const first = phrase.repeat
			? firstRepeatTime(phrase.at, { ...phrase.repeat, zone: localTimeZone() }, NOW.getTime())
			: phrase.at;
		return { text: phrase.text, repeat: phrase.repeat, first: new Date(first) };
	};
}

const daily: TypedRepeat = { unit: 'day', every: 1 };
const weekly = (...weekdays: number[]): TypedRepeat => ({ unit: 'week', every: 1, weekdays });
const workweek = weekly(1, 2, 3, 4, 5);

describe('English repeats', async () => {
	const read = await reader('en');

	it.each([
		['every day at 9', daily, at(10, 22, 9)],
		['daily at 7pm', daily, at(10, 21, 19)],
		['every monday at 9am', weekly(1), at(10, 26, 9)],
		['mondays and wednesdays at 9', weekly(1, 3), at(10, 26, 9)],
		['every tue, thu at 18:00', weekly(2, 4), at(10, 22, 18)],
		['every weekday at 8', workweek, at(10, 22, 8)],
		['every 2 weeks', { unit: 'week', every: 2 }, at(10, 21, 12)],
		['every other day', { unit: 'day', every: 2 }, at(10, 21, 12)],
		['fortnightly', { unit: 'week', every: 2 }, at(10, 21, 12)],
		['monthly', { unit: 'month', every: 1 }, at(10, 21, 12)],
		['every year on december 24', { unit: 'year', every: 1 }, at(12, 24, 12)],
		['every morning', daily, at(10, 22, 8)],
		['every mon-fri at 9', workweek, at(10, 22, 9)],
		['monday to friday at 9', workweek, at(10, 22, 9)],
		['every tuesday through thursday at 9', weekly(2, 3, 4), at(10, 22, 9)],
		['every month on the 15th at 9', { unit: 'month', every: 1 }, at(11, 15, 9)],
		['the 1st of every month', { unit: 'month', every: 1 }, at(11, 1, 12)],
		['every 2 months on the 31st', { unit: 'month', every: 2 }, at(10, 31, 12)]
	] as const)('reads "%s"', (text, repeat, first) => {
		const phrase = read(text);
		expect(phrase?.repeat).toEqual(repeat);
		expect(phrase?.first).toEqual(first);
	});

	it('finds the repeat and the time inside a sentence', () => {
		expect(read('call mum every sunday at 6pm please')).toMatchObject({
			text: 'every sunday at 6pm',
			repeat: weekly(0),
			first: at(10, 25, 18)
		});
	});

	it('reads nothing from a repeat there is none of', () => {
		expect(read('every 2 hours')).toBeNull();
		expect(read('every 15 minutes')).toBeNull();
	});

	it('shows words between the repeat and its time as not read', () => {
		expect(read('every monday in the gym at 9')?.text).toBe('every monday … at 9');
		expect(read('tomorrow and then every day')?.text).toBe('tomorrow … every day');
		expect(read('every year on march 5')?.text).toBe('every year on march 5');
		expect(read('every day at noon')?.text).toBe('every day at noon');
	});

	it('takes a run of days for one stay unless it says "every"', () => {
		expect(read('friday to sunday')?.repeat).toBeUndefined();
	});

	it('reads no repeat from a single time', () => {
		expect(read('tomorrow at 9')?.repeat).toBeUndefined();
		expect(read('everyone at 9')?.repeat).toBeUndefined();
	});
});

describe('Slovak and Czech repeats', async () => {
	const slovak = await reader('sk');
	const czech = await reader('cs');

	it.each([
		['každý deň o 9', daily, at(10, 22, 9)],
		['denne o 20', daily, at(10, 21, 20)],
		['každý pondelok o 8', weekly(1), at(10, 26, 8)],
		// A repeat comes at a time of the day: this is no start in seven hours.
		['každý deň o 7 hodín', daily, at(10, 22, 7)],
		['každý deň o 2 hodiny', daily, at(10, 22, 2)],
		['každý pondelok o 9 hodín', weekly(1), at(10, 26, 9)],
		['o 9 hodín každý pondelok', weekly(1), at(10, 26, 9)],
		['každú stredu', weekly(3), at(10, 21, 12)],
		['v pondelky a v stredy o 9', weekly(1, 3), at(10, 26, 9)],
		['každý pracovný deň o 7:30', workweek, at(10, 22, 7, 30)],
		['každé 2 týždne', { unit: 'week', every: 2 }, at(10, 21, 12)],
		['každý druhý deň', { unit: 'day', every: 2 }, at(10, 21, 12)],
		['každý mesiac', { unit: 'month', every: 1 }, at(10, 21, 12)],
		['každé ráno', daily, at(10, 22, 8)],
		['KAZDY VECER', daily, at(10, 21, 18)],
		['každý večer o 8', daily, at(10, 21, 20)],
		['pondelok až piatok o 8', workweek, at(10, 22, 8)],
		['od pondelka do piatka o 8', workweek, at(10, 22, 8)],
		['každý mesiac 15. o 9', { unit: 'month', every: 1 }, at(11, 15, 9)],
		['mesačne 1.', { unit: 'month', every: 1 }, at(11, 1, 12)]
	] as const)('Slovak reads "%s"', (text, repeat, first) => {
		const phrase = slovak(text);
		expect(phrase?.repeat).toEqual(repeat);
		expect(phrase?.first).toEqual(first);
	});

	it.each([
		['každý den v 9', daily, at(10, 22, 9)],
		['každé pondělí', weekly(1), at(10, 26, 12)],
		['každou středu v 18', weekly(3), at(10, 21, 18)],
		['ve všední dny v 8', workweek, at(10, 22, 8)],
		['každé 3 týdny', { unit: 'week', every: 3 }, at(10, 21, 12)],
		['týdně', { unit: 'week', every: 1 }, at(10, 21, 12)]
	] as const)('Czech reads "%s"', (text, repeat, first) => {
		const phrase = czech(text);
		expect(phrase?.repeat).toEqual(repeat);
		expect(phrase?.first).toEqual(first);
	});

	it('reads accents typed as separate marks, and gives back the whole of them', () => {
		const decomposed = 'pripomeň každý piatok o 17'.normalize('NFD');
		expect(slovak(decomposed)).toMatchObject({
			text: 'každý piatok o 17'.normalize('NFD'),
			repeat: weekly(5),
			first: at(10, 23, 17)
		});
		expect(slovak('každý deň o 9 večer'.normalize('NFD'))?.text).toBe(
			'každý deň o 9 večer'.normalize('NFD')
		);
	});
});

describe('repeats in the other languages', () => {
	it.each([
		['de', 'jeden Montag um 9', weekly(1)],
		['de', 'alle 2 Wochen', { unit: 'week', every: 2 }],
		['de', 'täglich um 7', daily],
		['de', 'werktags um 8', workweek],
		['de', 'montags und freitags', weekly(1, 5)],
		['es', 'todos los lunes a las 9', weekly(1)],
		['es', 'cada 2 semanas', { unit: 'week', every: 2 }],
		['es', 'todos los días', daily],
		['es', 'de lunes a viernes', workweek],
		['fr', 'tous les lundis à 9h', weekly(1)],
		['fr', 'tous les deux jours', { unit: 'day', every: 2 }],
		['fr', 'chaque mois', { unit: 'month', every: 1 }],
		['fr', 'en semaine', workweek],
		['it', 'ogni lunedì alle 9', weekly(1)],
		['it', 'tutti i giorni', daily],
		['it', 'ogni 2 settimane', { unit: 'week', every: 2 }],
		['nl', 'elke maandag om 9 uur', weekly(1)],
		['nl', 'om de 2 weken', { unit: 'week', every: 2 }],
		['nl', 'dagelijks', daily],
		['pt', 'toda segunda às 9', weekly(1)],
		['pt', 'todos os dias', daily],
		['pt', 'a cada 2 semanas', { unit: 'week', every: 2 }],
		['fi', 'joka maanantai klo 9', weekly(1)],
		['fi', 'joka toinen viikko', { unit: 'week', every: 2 }],
		['fi', '2 viikon välein', { unit: 'week', every: 2 }],
		['fi', 'arkisin', workweek],
		['id', 'setiap senin jam 9', weekly(1)],
		['id', 'setiap hari', daily],
		['id', 'setiap minggu', { unit: 'week', every: 1 }],
		['id', 'setiap hari minggu', weekly(0)],
		['ru', 'каждый понедельник в 9', weekly(1)],
		['ru', 'каждые 2 недели', { unit: 'week', every: 2 }],
		['ru', 'ежедневно', daily],
		['ru', 'по средам', weekly(3)],
		['uk', 'щопонеділка о 9', weekly(1)],
		['uk', 'кожні 2 тижні', { unit: 'week', every: 2 }],
		['uk', 'щодня', daily],
		['uk', 'кожну п’ятницю о 9', weekly(5)],
		['ar', 'كل يوم', daily],
		['ar', 'كل يوم الاثنين', weekly(1)],
		['ar', 'كل يوم الاثنين والأربعاء', weekly(1, 3)],
		['ar', 'كل أسبوعين', { unit: 'week', every: 2 }],
		['ar', 'يومياً', daily],
		['ja', '毎日9時', daily],
		['ja', '毎週月曜', weekly(1)],
		['ja', '隔週', { unit: 'week', every: 2 }],
		['ja', '2週間ごと', { unit: 'week', every: 2 }],
		['ja', '毎朝', daily],
		['zh', '每天9点', daily],
		['zh', '每周一', weekly(1)],
		['zh', '每星期三和五', weekly(3, 5)],
		['zh', '每两个月', { unit: 'month', every: 2 }],
		['zh', '工作日', workweek]
	] as const)('%s reads "%s"', async (language, text, repeat) => {
		const phrase = (await reader(language))(text);
		expect(phrase?.repeat).toEqual(repeat);
		// The line under the field shows what was used.
		expect(phrase?.text).toBe(text);
	});

	it.each([
		['sk', 'každé doobedie', at(10, 22, 8)],
		['sk', 'každé poobedie', at(10, 21, 15)],
		['sk', 'každú noc o 2', at(10, 22, 2)],
		['sk', 'každý večer 8', at(10, 21, 20)],
		['sk', '8 každý večer', at(10, 21, 20)],
		['cs', 'každé dopoledne', at(10, 22, 8)],
		['cs', 'každou noc', at(10, 21, 18)],
		['es', 'cada mañana', at(10, 22, 8)],
		['es', 'todas las mañanas', at(10, 22, 8)],
		['es', 'todas las noches a las 9', at(10, 21, 21)],
		['fr', 'tous les matins', at(10, 22, 8)],
		['fr', 'tous les soirs à 9h', at(10, 21, 21)],
		['it', 'tutte le sere', at(10, 21, 18)],
		['it', 'tutti i pomeriggi', at(10, 21, 15)],
		['pt', 'todas as noites', at(10, 21, 18)],
		['fi', 'joka aamu', at(10, 22, 8)],
		['fi', 'joka yö klo 2', at(10, 22, 2)],
		['ru', 'каждое утро', at(10, 22, 8)],
		['ru', 'каждый вечер в 9', at(10, 21, 21)],
		['uk', 'кожен вечір', at(10, 21, 18)],
		['ar', 'كل صباح', at(10, 22, 8)],
		['ja', '毎夕方', at(10, 21, 18)],
		['zh', '每晚9点', at(10, 21, 21)],
		// A lone number beside the part of the day.
		['en', 'every night 10', at(10, 21, 22)],
		['en', '10 every night', at(10, 21, 22)],
		['en', 'every night 10 tomorrow', at(10, 22, 22)],
		['en', 'every night 9', at(10, 21, 21)],
		['en', 'every night 2', at(10, 22, 2)],
		['en', '9 every night', at(10, 21, 21)],
		['en', 'every night 9 tomorrow', at(10, 22, 21)],
		['es', 'cada noche 9', at(10, 21, 21)],
		['sk', 'každú noc 9', at(10, 21, 21)],
		['ru', 'каждый вечер 9', at(10, 21, 21)],
		['ja', '毎晩9', at(10, 21, 21)],
		['de', 'jeden Abend 8', at(10, 21, 20)],
		['de', 'jeden Morgen 7', at(10, 22, 7)],
		['fr', 'chaque soir 9', at(10, 21, 21)],
		['fr', 'chaque matin 7', at(10, 22, 7)],
		// Small hours belong to the night, not to the evening.
		['en', 'every evening at 4', at(10, 21, 16)],
		['en', 'every evening at 4:30', at(10, 21, 16, 30)],
		['en', 'every night at 2', at(10, 22, 2)],
		['sk', 'každý večer o 4', at(10, 21, 16)],
		['cs', 'každý večer ve 4', at(10, 21, 16)],
		['fr', 'chaque soir à 4h', at(10, 21, 16)]
	] as const)('%s reads the part of the day in "%s"', async (language, text, first) => {
		expect((await reader(language))(text)).toEqual({ text, repeat: daily, first });
	});

	// Friday night's 2:00 is on Saturday, as in "friday night at 2".
	it.each([
		['en', 'every friday night at 12', weekly(6), at(10, 24, 0)],
		['en', 'every friday night at 2', weekly(6), at(10, 24, 2)],
		['en', 'every friday night 2', weekly(6), at(10, 24, 2)],
		['en', 'every friday night at 2am', weekly(6), at(10, 24, 2)],
		['en', 'every friday night at 12:30pm', weekly(5), at(10, 23, 12, 30)],
		['ja', '毎週金曜夜2:30', weekly(6), at(10, 24, 2, 30)],
		['en', 'every friday night at midnight', weekly(6), at(10, 24, 0)],
		['en', 'every saturday night at 1', weekly(0), at(10, 25, 1)],
		['en', 'every weekday night at 2', weekly(2, 3, 4, 5, 6), at(10, 22, 2)],
		['es', 'cada viernes noche a las 2', weekly(6), at(10, 24, 2)],
		['zh', '每周五晚上2点', weekly(6), at(10, 24, 2)],
		['en', 'every friday night at 9', weekly(5), at(10, 23, 21)],
		['en', 'every friday at 2 at night', weekly(5), at(10, 23, 2)],
		['en', 'every friday at 2am', weekly(5), at(10, 23, 2)]
	] as const)(
		'%s puts the night hour on its day in "%s"',
		async (language, text, repeat, first) => {
			expect((await reader(language))(text)).toEqual({ text, repeat, first });
		}
	);

	it('takes a number of other things for no hour', async () => {
		expect((await reader('en'))('every night 2 pills')).toEqual({
			text: 'every night',
			repeat: daily,
			first: at(10, 21, 18)
		});
	});

	it.each([
		['sk', 'každé ráno a večer', 'každé ráno', at(10, 22, 8)],
		['sk', 'každé ráno aj večer', 'každé ráno', at(10, 22, 8)],
		['sk', 'každé ráno a večer o 8', 'každé ráno', at(10, 22, 8)],
		['sk', 'každé ráno a o 8 večer', 'každé ráno … o 8 večer', at(10, 21, 20)],
		['en', 'every morning and evening', 'every morning', at(10, 22, 8)],
		['nl', 'elke ochtend en avond', 'elke ochtend', at(10, 22, 8)]
	] as const)('%s shows what it left out of "%s"', async (language, text, read, first) => {
		expect((await reader(language))(text)).toEqual({ text: read, repeat: daily, first });
	});

	it('takes the time typed with the repeat', async () => {
		expect((await reader('de'))('jeden Montag um 9')?.first).toEqual(at(10, 26, 9));
		expect((await reader('ja'))('毎日9時')?.first).toEqual(at(10, 22, 9));
		expect((await reader('zh'))('每周一下午')?.first).toEqual(at(10, 26, 15));
	});
});
