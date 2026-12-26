/**
 * parity-eclipses.mjs — затмения клиентского календаря против эталона
 * серверного календаря (calendar/v2) за 2026–2027.
 *
 *   node bench/parity-eclipses.mjs
 *
 * Сравниваем дату (минута, UTC), тип (eclS/eclL), вид (total/annular/…),
 * планеты и долготы Солнца/Луны из computeCalendar (src/calendar.js).
 */
import path from 'node:path';
import createModule from '../dist/sweph.mjs';
import { createSweph } from '../src/sweph.js';
import { installEphe } from './ephe.mjs';
import { computeCalendar } from '../src/calendar.js';

// Эталон — html/data/calendar/2026.json и 2027.json (astro-core).
const EXPECTED = {
	2026: [
		{ d: '2026-02-17T12:11', t: 'eclS', a: 'annular', p: ['0', '1'], de: [328, 328] },
		{ d: '2026-03-03T11:33', t: 'eclL', a: 'total', p: ['0', '1'], de: [342, 162] },
		{ d: '2026-08-12T17:45', t: 'eclS', a: 'total', p: ['0', '1'], de: [140, 140] },
		{ d: '2026-08-28T04:12', t: 'eclL', a: 'partial', p: ['0', '1'], de: [154, 334] },
	],
	2027: [
		{ d: '2027-02-06T15:59', t: 'eclS', a: 'annular', p: ['0', '1'], de: [317, 317] },
		{ d: '2027-02-20T23:12', t: 'eclL', a: 'penumbral', p: ['0', '1'], de: [332, 151] },
		{ d: '2027-07-18T16:03', t: 'eclL', a: 'penumbral', p: ['0', '1'], de: [115, 295] },
		{ d: '2027-08-02T10:06', t: 'eclS', a: 'total', p: ['0', '1'], de: [129, 129] },
		{ d: '2027-08-17T07:13', t: 'eclL', a: 'penumbral', p: ['0', '1'], de: [144, 324] },
	],
};

const swe = await createSweph(createModule, {
	ephePath: '/ephe',
	moduleOptions: { locateFile: (p) => path.join(process.cwd(), 'dist', p) },
});
await installEphe(swe);

const fails = [];
for (const [yearStr, want] of Object.entries(EXPECTED)) {
	const year = Number(yearStr);
	const got = await computeCalendar(swe, {
		startMs: Date.UTC(year, 0, 1) - 24 * 3600 * 1000,
		endMs: Date.UTC(year, 11, 31, 23, 59) + 24 * 3600 * 1000,
		timeZone: 'UTC',
		eventTypes: ['eclS', 'eclL'],
	});
	if (got.length !== want.length) {
		fails.push(`${year}: событий ${got.length}, ожидалось ${want.length}`);
	}
	for (let i = 0; i < Math.min(got.length, want.length); i++) {
		const g = got[i];
		const w = want[i];
		for (const f of ['d', 't', 'a', 'p', 'de']) {
			if (JSON.stringify(g[f]) !== JSON.stringify(w[f])) {
				fails.push(`${year}[${i}] ${f}: ${JSON.stringify(g[f])} != ${JSON.stringify(w[f])}`);
			}
		}
	}
}

if (fails.length) {
	for (const f of fails) console.error('ПРОВАЛ:', f);
	process.exit(1);
}
console.log(JSON.stringify({ ok: true, years: Object.keys(EXPECTED), eclipses: 9 }));
