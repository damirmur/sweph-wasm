/**
 * accuracy-modes.mjs — точность lite (Moshier) и сдвиг дат событий vs сервер.
 *
 *   node bench/accuracy-modes.mjs
 *
 * Сравнивает:
 *   - одиночный натал: позиции lite/full vs /api/v1/natal;
 *   - календарь 2030: события lite/full vs /api/v1/calendar;
 *   - natal-period 2026 (шаг 1 д, orb 1°, newton): события lite/full vs сервер.
 * Сервер — ASTRO_URL (по умолчанию http://127.0.0.1:8084).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import createModule from '../dist/sweph.mjs';
import { createSweph, DEFAULT_PLANETS } from '../src/sweph.js';
import { computeNatal, computeNatalPeriod, jdFromMs } from '../src/astro.js';
import { createCalendarClient } from '../src/calendar.js';
import { installEphe } from './ephe.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = (process.env.ASTRO_URL || 'http://127.0.0.1:8084').replace(/\/+$/, '');
const opts = { locateFile: (p) => path.join(root, 'dist', p) };
const lite = await createSweph(createModule, { ephePath: '/ephe', moduleOptions: opts });
const full = await createSweph(createModule, { ephePath: '/ephe', moduleOptions: opts });
await installEphe(full);

const api = async (pathname) => {
	const r = await fetch(server + pathname);
	if (!r.ok) throw new Error(`${pathname}: HTTP ${r.status}`);
	return r.json();
};

// 1. Одиночный натал: позиции планет lite/full vs сервер.
const natalMs = Date.UTC(1990, 4, 15, 11, 30);
const natalParams = 'date=1990-05-15&time=11:30&lat=55.75&lon=37.61&hsys=P';
const srvNatal = (await api('/api/v1/natal?' + natalParams)).data;
const liteNatal = computeNatal(lite, { jd: jdFromMs(lite, natalMs), lat: 55.75, lon: 37.61 });
const fullNatal = computeNatal(full, { jd: jdFromMs(full, natalMs), lat: 55.75, lon: 37.61 });
const srvById = new Map(srvNatal.planets.map(([id, p]) => [Number(id), p[0]]));
const diffMax = (chart, want) => {
	let max = 0;
	let at = null;
	for (const p of chart.planets) {
		const w = want.get(Number(p.id));
		if (typeof w !== 'number') continue;
		const d = Math.abs(p.lon - w);
		if (d > max) { max = d; at = Number(p.id); }
	}
	return { maxDeg: max, planet: at };
};
const natal = {
	liteVsFullMaxDeg: diffMax(liteNatal, new Map(fullNatal.planets.map((p) => [p.id, p.lon]))).maxDeg,
	liteVsServer: diffMax(liteNatal, srvById),
	fullVsServer: diffMax(fullNatal, srvById),
};

// 2. Календарь 2030: полнота и сдвиг дат событий vs сервер.
const calSrv = (await api('/api/v1/calendar?year=2030&month=0')).data;
const calLite = await createCalendarClient(lite)({ year: 2030, month: 0, timeZone: 'UTC' });
const calFull = await createCalendarClient(full)({ year: 2030, month: 0, timeZone: 'UTC' });

function eventKey(e) {
	return [e.t, (e.p || []).join(','), e.a || '', JSON.stringify(e.de || ''), e.s ?? '', e.chS || '', e.end || '', e.r ?? ''].join('|');
}
function msOf(e) {
	return Date.parse(/[zZ]$/.test(e.d) ? e.d : e.d + 'Z');
}
function compareEvents(got, want) {
	const bucket = (list) => {
		const m = new Map();
		for (const e of list) {
			const k = eventKey(e);
			if (!m.has(k)) m.set(k, []);
			m.get(k).push(msOf(e));
		}
		for (const arr of m.values()) arr.sort((a, b) => a - b);
		return m;
	};
	const gm = bucket(got);
	const wm = bucket(want);
	let missing = 0;
	let extra = 0;
	let paired = 0;
	let maxShiftMs = 0;
	let maxShiftKey = '';
	for (const [k, ws] of wm) {
		const gs = gm.get(k) || [];
		paired += Math.min(ws.length, gs.length);
		missing += Math.max(0, ws.length - gs.length);
		for (let i = 0; i < Math.min(ws.length, gs.length); i++) {
			const d = Math.abs(ws[i] - gs[i]);
			if (d > maxShiftMs) { maxShiftMs = d; maxShiftKey = k; }
		}
	}
	for (const [k, gs] of gm) {
		const ws = wm.get(k) || [];
		extra += Math.max(0, gs.length - ws.length);
	}
	return {
		got: got.length, want: want.length, paired, missing, extra,
		maxShiftSec: maxShiftMs / 1000, maxShiftKey,
	};
}
const calendar = {
	events: { lite: calLite.length, full: calFull.length, server: calSrv.length },
	liteVsFull: compareEvents(calLite, calFull),
	fullVsServer: compareEvents(calFull, calSrv),
	liteVsServer: compareEvents(calLite, calSrv),
};

// 3. Natal-period 2026: события lite/full vs сервер (1 год, шаг 1 день).
const startMs = Date.UTC(2026, 0, 1);
const endMs = Date.UTC(2026, 11, 31, 23, 59);
const periodOptsLite = {
	natal: { jd: jdFromMs(lite, natalMs), lat: 55.75, lon: 37.61 },
	startJd: jdFromMs(lite, startMs), endJd: jdFromMs(lite, endMs),
	startMs, stepHours: 24, maxOrb: 1, transitPlanets: DEFAULT_PLANETS, refine: 'golden',
};
const periodOptsFull = {
	...periodOptsLite,
	natal: { jd: jdFromMs(full, natalMs), lat: 55.75, lon: 37.61 },
	startJd: jdFromMs(full, startMs), endJd: jdFromMs(full, endMs),
};
const npLite = await computeNatalPeriod(lite, periodOptsLite);
const npFull = await computeNatalPeriod(full, periodOptsFull);
const npSrv = (await api('/api/v1/natal-period?' + new URLSearchParams({
	date: '1990-05-15', time: '11:30', lat: '55.75', lon: '37.61', hsys: 'P',
	start: '2026-01-01 00:00', end: '2026-12-31 23:59', step: '24', max_orb: '1',
}).toString())).data.aspects;

// Для natal-period ключ — (transit, natal, type, kind); дата сравнивается отдельно.
function periodKey(e) {
	return `${e.transit_id}|${e.natal_id}|${e.type}|${e.kind}`;
}
function comparePeriod(got, want) {
	const bucket = (list) => {
		const m = new Map();
		for (const e of list) {
			const k = periodKey(e);
			if (!m.has(k)) m.set(k, []);
			m.get(k).push(Date.parse(/[zZ]$/.test(e.date) ? e.date : e.date + 'Z'));
		}
		for (const arr of m.values()) arr.sort((a, b) => a - b);
		return m;
	};
	const gm = bucket(got);
	const wm = bucket(want);
	let missing = 0, extra = 0, paired = 0, maxShiftMs = 0, maxShiftKey = '';
	for (const [k, ws] of wm) {
		const gs = gm.get(k) || [];
		paired += Math.min(ws.length, gs.length);
		missing += Math.max(0, ws.length - gs.length);
		for (let i = 0; i < Math.min(ws.length, gs.length); i++) {
			const d = Math.abs(ws[i] - gs[i]);
			if (d > maxShiftMs) { maxShiftMs = d; maxShiftKey = k; }
		}
	}
	for (const [k, gs] of gm) {
		const ws = wm.get(k) || [];
		extra += Math.max(0, gs.length - ws.length);
	}
	return { got: got.length, want: want.length, paired, missing, extra, maxShiftSec: maxShiftMs / 1000, maxShiftKey };
}
const natalPeriod = {
	events: { lite: npLite.aspects.length, full: npFull.aspects.length, server: npSrv.length },
	liteVsFull: comparePeriod(npLite.aspects, npFull.aspects),
	liteVsServer: comparePeriod(npLite.aspects, npSrv),
	fullVsServer: comparePeriod(npFull.aspects, npSrv),
};

console.log(JSON.stringify({ natal, calendar, natalPeriod }, null, 2));
process.exit(0);
