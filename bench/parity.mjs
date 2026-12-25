/**
 * parity.mjs — паритет wasm против нативной сборки той же обёртки.
 *
 * Обе стороны используют одну и ту же версию Swiss Ephemeris (2.10.03) и те же
 * файлы .se1; разница должна быть на уровне ошибки округления double.
 *
 *   ./scripts/build-native.sh && ./scripts/build-wasm.sh && node bench/parity.mjs
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import createModule from '../dist/sweph.mjs';
import { createSweph, DEFAULT_PLANETS } from '../src/sweph.js';
import { installEphe } from './ephe.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const native = path.join(root, 'dist/native/astro-bench');
const ephe = path.join(root, 'ephe');

const swe = await createSweph(createModule, {
	ephePath: '/ephe',
	moduleOptions: { locateFile: (p) => path.join(root, 'dist', p) },
});
await installEphe(swe);
const startJd = swe.utcToJd({ year: 1990, month: 1, day: 1 });
const steps = 400;
const stepDays = 1;
const planets = DEFAULT_PLANETS;

function runNative(flags, ids) {
	const args = flags ? ['--flags', String(flags)] : [];
	args.push(ephe, String(startJd), String(stepDays), String(steps), ...ids.map(String));
	return JSON.parse(execFileSync(native, args, { maxBuffer: 64 * 1024 * 1024 }).toString('utf8'));
}

const SE_HELIO = 2 | 8 | 256; // SWIEPH | HELCTR | SPEED
const ref = runNative(0, planets);
const res = await swe.period({ startJd, stepDays, steps, planets });

// positions() пачкой должен совпадать с одиночным position() по каждому id
// (календарь считает все 12 планет за час одним вызовом).
const lonMany = new Float64Array(planets.length);
const speedMany = new Float64Array(planets.length);
let maxPosDiff = 0;
for (const jd of [startJd, startJd + 123.456]) {
	swe.positions(jd, planets, lonMany, speedMany);
	for (let k = 0; k < planets.length; k++) {
		const p = swe.position(jd, planets[k]);
		maxPosDiff = Math.max(maxPosDiff, Math.abs(p.lon - lonMany[k]), Math.abs(p.speed - speedMany[k]));
	}
}

// positionsSeries: неравномерные моменты и разные планеты в одной пачке.
const jdSeries = new Float64Array([startJd, startJd + 123.456, startJd + 400.5]);
const idSeries = new Int32Array([0, 1, 12]);
const seriesRes = swe.positionsSeries(jdSeries, idSeries);
let maxSeriesDiff = 0;
for (let i = 0; i < jdSeries.length; i++) {
	const p = swe.position(jdSeries[i], idSeries[i]);
	maxSeriesDiff = Math.max(
		maxSeriesDiff,
		Math.abs(p.lon - seriesRes.lon[i]),
		Math.abs(p.lat - seriesRes.lat[i]),
		Math.abs(p.speed - seriesRes.speed[i]),
	);
}

if (ref.steps !== steps || ref.n !== planets.length) {
	throw new Error(`нативная сборка вернула ${ref.steps}×${ref.n}, ожидалось ${steps}×${planets.length}`);
}

let maxLon = 0, maxLat = 0, maxSpeed = 0;
let atLon = 0, atLat = 0, atSpeed = 0;
for (let i = 0; i < steps; i++) {
	for (let k = 0; k < planets.length; k++) {
		const idx = i * planets.length + k;
		const base = idx * 4;
		const dLon = Math.abs(res.lon[idx] - ref.data[base + 1]);
		const dLat = Math.abs(res.lat[idx] - ref.data[base + 2]);
		const dSpeed = Math.abs(res.speed[idx] - ref.data[base + 3]);
		if (dLon > maxLon) { maxLon = dLon; atLon = idx; }
		if (dLat > maxLat) { maxLat = dLat; atLat = idx; }
		if (dSpeed > maxSpeed) { maxSpeed = dSpeed; atSpeed = idx; }
	}
}

// Гелиоцентрический режим: те же 12 тел не годится (Солнце/узлы/Лилит всегда
// 0°), поэтому нативная и wasm-сборки сравниваются на наборе 1..9.
const helioPlanets = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const refHelio = runNative(SE_HELIO, helioPlanets);
const resHelio = await swe.period({ startJd, stepDays, steps, planets: helioPlanets, flag: SE_HELIO });
let maxHelioLon = 0, maxHelioLat = 0, maxHelioSpeed = 0;
let atHelio = 0;
for (let i = 0; i < steps; i++) {
	for (let k = 0; k < helioPlanets.length; k++) {
		const idx = i * helioPlanets.length + k;
		const base = idx * 4;
		const dLon = Math.abs(resHelio.lon[idx] - refHelio.data[base + 1]);
		const dLat = Math.abs(resHelio.lat[idx] - refHelio.data[base + 2]);
		const dSpeed = Math.abs(resHelio.speed[idx] - refHelio.data[base + 3]);
		if (dLon > maxHelioLon) { maxHelioLon = dLon; atHelio = idx; }
		if (dLat > maxHelioLat) maxHelioLat = dLat;
		if (dSpeed > maxHelioSpeed) maxHelioSpeed = dSpeed;
	}
}
// Флаг обязан реально менять данные, а не игнорироваться.
const topoMercury = res.planets.indexOf(2);
const helioMercury = helioPlanets.indexOf(2);
const merDiff = Math.abs(res.lon[topoMercury] - resHelio.lon[helioMercury]);

const report = {
	wasmVersion: swe.version,
	nativeVersion: ref.version,
	steps,
	planets: planets.length,
	points: steps * planets.length,
	maxAbsDiff: {
		lon: maxLon, lonAt: atLon,
		lat: maxLat, latAt: atLat,
		speed: maxSpeed, speedAt: atSpeed,
		positionsVsPosition: maxPosDiff,
		positionsSeriesVsPosition: maxSeriesDiff,
	},
	helio: {
		planets: helioPlanets.length,
		maxLon: maxHelioLon, at: atHelio,
		maxLat: maxHelioLat, maxSpeed: maxHelioSpeed,
		mercuryDiff: merDiff,
	},
};
console.log(JSON.stringify(report, null, 2));

const limit = 1e-9;
const bad = maxLon > limit || maxLat > limit || maxSpeed > limit
	|| maxPosDiff > limit || maxSeriesDiff > limit
	|| maxHelioLon > limit || maxHelioLat > limit || maxHelioSpeed > limit;
if (bad) {
	console.error(`ПРОВАЛ: расхождение больше ${limit}° (positions vs position: ${maxPosDiff}, series: ${maxSeriesDiff}, helio: ${maxHelioLon})`);
	process.exit(1);
}
if (!(merDiff > 1)) {
	console.error(`ПРОВАЛ: гелиоцентрический флаг не меняет данные (Меркурий Δ=${merDiff}°)`);
	process.exit(1);
}
console.log('паритет: ok');
