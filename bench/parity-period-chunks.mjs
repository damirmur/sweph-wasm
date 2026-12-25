/**
 * parity-period-chunks.mjs — параллельная схема не меняет результат.
 *
 * Период режется на куски: каждый кусок считает только позиции и ряды
 * (computePeriodChunk), затем main собирает общий массив и один раз проходит
 * scanPeriod + resolveExactTasks. Сравниваем с последовательным
 * computeNatalPeriod на том же периоде.
 *
 *   node bench/parity-period-chunks.mjs
 */
import path from 'node:path';
import createModule from '../dist/sweph.mjs';
import { createSweph } from '../src/sweph.js';
import { installEphe } from './ephe.mjs';
import {
	computeNatalPeriod, computePeriodChunk, periodContext,
	scanPeriod, resolveExactTasks, sortPeriodEvents, jdFromMs,
} from '../src/astro.js';

const swe = await createSweph(createModule, {
	ephePath: '/ephe',
	moduleOptions: { locateFile: (p) => path.join(process.cwd(), 'dist', p) },
});
await installEphe(swe);

const years = Number(process.env.YEARS || 3);
const stepHours = Number(process.env.STEP_HOURS || 24);
const parts = Number(process.env.PARTS || 4);
const startMs = Date.UTC(2026, 0, 1);
const endMs = startMs + Math.round(years * 365.25 * 24) * 3600 * 1000;
const natalMs = Date.UTC(1990, 4, 15, 11, 30);
const natal = { jd: jdFromMs(swe, natalMs), lat: 55.75, lon: 37.61 };
const startJd = jdFromMs(swe, startMs);
const endJd = jdFromMs(swe, endMs);

const tFull = performance.now();
const full = await computeNatalPeriod(swe, {
	natal, startJd, endJd, startMs, stepHours,
	refine: 'newton', timeZone: 'UTC',
});
const fullMs = performance.now() - tFull;

// ── режем на куски ────────────────────────────────────────────────────────
const stepDays = stepHours / 24;
const stepMs = stepHours * 3600 * 1000;
const totalSteps = Math.floor((endJd - startJd) / stepDays + 1e-9) + 1;
const size = Math.ceil(totalSteps / parts);
const chunks = [];
for (let from = 0; from < totalSteps; from += size) {
	const to = Math.min(totalSteps, from + size);
	chunks.push({
		startJd: startJd + from * stepDays,
		endJd: startJd + (to - 1) * stepDays,
		startMs: startMs + from * stepMs,
	});
}

const t0 = performance.now();
const partsOut = [];
for (const c of chunks) {
	partsOut.push(await computePeriodChunk(swe, {
		natal, startJd: c.startJd, endJd: c.endJd, startMs: c.startMs,
		stepHours, timeZone: 'UTC', chunkSteps: 256,
	}));
}
const chunkMs = performance.now() - t0;

const nT = Object.keys(full.transits.planets).length;
const lon = new Float64Array(totalSteps * nT);
const speed = new Float64Array(totalSteps * nT);
let offset = 0;
for (const p of partsOut) {
	lon.set(p.lon, offset);
	speed.set(p.speed, offset);
	offset += p.lon.length;
}
const series = { date: [], planets: {} };
for (const k of Object.keys(partsOut[0].series.planets)) series.planets[k] = [];
for (const p of partsOut) {
	series.date.push(...p.series.date);
	for (const k of Object.keys(series.planets)) series.planets[k].push(...p.series.planets[k]);
}

const ctx = periodContext({
	natal: partsOut[0].natal, startJd, endJd, startMs, stepHours,
	timeZone: 'UTC', msFromJd: (jd) => jdFromMs(swe, jd),
});
const scan = scanPeriod({ positions: { lon, speed, steps: totalSteps }, ctx });
const exact = resolveExactTasks(swe, scan.tasks, {
	startMs: ctx.startMs, endMs: ctx.endMs,
	halfWindowMs: ctx.halfWindowMs, refine: 'newton', timeZone: 'UTC',
});
const exactSeq = resolveExactTasks(swe, scan.tasks, {
	startMs: ctx.startMs, endMs: ctx.endMs,
	halfWindowMs: ctx.halfWindowMs, refine: 'newton', timeZone: 'UTC', batch: false,
});
const got = {
	natal: partsOut[0].natal,
	transits: series,
	aspects: sortPeriodEvents(scan.events.concat(exact.events)),
};
const gotSeq = sortPeriodEvents(scan.events.concat(exactSeq.events));

// ── сравнение ─────────────────────────────────────────────────────────────
const fails = [];
if (JSON.stringify(got.natal) !== JSON.stringify(full.natal)) fails.push('natal');
if (got.transits.date.length !== full.transits.date.length) {
	fails.push(`срезов: ${got.transits.date.length} != ${full.transits.date.length}`);
}
for (let i = 0; i < Math.min(got.transits.date.length, full.transits.date.length); i++) {
	if (got.transits.date[i] !== full.transits.date[i]) {
		fails.push(`дата[${i}]: ${got.transits.date[i]} != ${full.transits.date[i]}`);
		break;
	}
}
for (const k of Object.keys(full.transits.planets)) {
	const a = got.transits.planets[k];
	const b = full.transits.planets[k];
	if (a.length !== b.length) {
		fails.push(`ряд ${k}: ${a.length} != ${b.length}`);
		continue;
	}
	for (let i = 0; i < a.length; i++) {
		if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1] || a[i][2] !== b[i][2]) {
			fails.push(`ряд ${k}[${i}]: ${JSON.stringify(a[i])} != ${JSON.stringify(b[i])}`);
			break;
		}
	}
}
const key = (e) => `${e.kind}|${e.transit_id}|${e.natal_id}|${e.angle}|${e.type}|${e.date}`;
const wa = [...full.aspects].sort((x, y) => key(x).localeCompare(key(y)));
const ga = [...got.aspects].sort((x, y) => key(x).localeCompare(key(y)));
if (wa.length !== ga.length) fails.push(`событий: ${ga.length} != ${wa.length}`);
for (let i = 0; i < Math.min(wa.length, ga.length); i++) {
	if (key(wa[i]) !== key(ga[i])) {
		fails.push(`событие[${i}]: ${key(ga[i])} != ${key(wa[i])}`);
		break;
	}
}
// Пакетный Newton должен совпадать с последовательным в точности.
const gs = [...gotSeq].sort((x, y) => key(x).localeCompare(key(y)));
if (gs.length !== ga.length) fails.push(`batch/seq событий: ${ga.length} != ${gs.length}`);
for (let i = 0; i < Math.min(gs.length, ga.length); i++) {
	if (key(gs[i]) !== key(ga[i]) || !Object.is(gs[i].orb, ga[i].orb)) {
		fails.push(`batch/seq[${i}]: ${key(ga[i])} orb ${ga[i].orb} != ${key(gs[i])} orb ${gs[i].orb}`);
		break;
	}
}

console.log(JSON.stringify({
	years, stepHours, parts: chunks.length, slices: totalSteps,
	events: `${got.aspects.length}/${full.aspects.length}`,
	fullMs: Math.round(fullMs),
	chunkMs: Math.round(chunkMs),
	diffs: fails.length,
}, null, 2));
if (fails.length) {
	for (const f of fails.slice(0, 15)) console.error('  ' + f);
	process.exit(1);
}
console.log('куски: паритет ok');
