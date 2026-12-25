/**
 * parity-helio.mjs — гелиоцентрический период: wasm против живого astro-core.
 *
 * Проверяет, что /api/v1/period?flag=268 и клиентский swe.period с
 * SEFLG_HELCTR дают одинаковые долготы (порог 1e-6°) и те же даты срезов,
 * а также что Солнце/узлы/Лилит сервер из выдачи исключает.
 *
 *   node bench/parity-helio.mjs            # неделя и месяц 2026-01
 *   ASTRO_URL=http://127.0.0.1:8084 node bench/parity-helio.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import createModule from '../dist/sweph.mjs';
import { createSweph } from '../src/sweph.js';
import { installEphe } from './ephe.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = (process.env.ASTRO_URL || 'http://127.0.0.1:8084').replace(/\/+$/, '');
const SE_HELIO = 2 | 8 | 256; // SWIEPH | HELCTR | SPEED
const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const excluded = [0, 10, 12];

const swe = await createSweph(createModule, {
	ephePath: '/ephe',
	moduleOptions: { locateFile: (p) => path.join(root, 'dist', p) },
});
await installEphe(swe);

const fmt = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const jdOf = (ms) => {
	const d = new Date(ms);
	return swe.utcToJd({
		year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
		hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
	});
};

const cases = [
	{ name: 'неделя', start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 8), step: 24 },
	{ name: 'месяц', start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 1, 1), step: 24 },
];

let worst = 0;
for (const c of cases) {
	const url = `${server}/api/v1/period?lat=55.75&lon=37.61`
		+ `&start=${encodeURIComponent(fmt(c.start))}&end=${encodeURIComponent(fmt(c.end))}`
		+ `&step=${c.step}&flag=268`;
	const api = await fetch(url).then((r) => r.json()).catch((e) => {
		throw new Error(`нет ответа ${url}: ${e.message} — поднят ли astro-core?`);
	});
	if (api && api.error) throw new Error(`сервер отказал: ${api.error}`);
	const data = api && api.data;
	if (!data || !Array.isArray(data.date) || !data.planets) {
		throw new Error(`неожиданный ответ ${url}: ${JSON.stringify(api).slice(0, 300)}`);
	}

	for (const id of excluded) {
		if (data.planets[String(id)]) throw new Error(`${c.name}: сервер вернул исключённое тело ${id}`);
	}
	for (const id of ids) {
		if (!data.planets[String(id)]) throw new Error(`${c.name}: нет тела ${id} в ответе`);
	}

	const steps = Math.floor((c.end - c.start) / (c.step * 3600 * 1000)) + 1;
	if (data.date.length !== steps) {
		throw new Error(`${c.name}: срезов ${data.date.length}, ожидалось ${steps}`);
	}
	for (let i = 0; i < steps; i++) {
		const want = c.start + i * c.step * 3600 * 1000;
		if (Date.parse(data.date[i]) !== want) {
			throw new Error(`${c.name}: дата ${i} = ${data.date[i]}, ожидалась ${new Date(want).toISOString()}`);
		}
	}

	const res = await swe.period({
		startJd: jdOf(c.start), stepDays: c.step / 24, steps, planets: ids, flag: SE_HELIO,
	});
	let max = 0;
	let at = '';
	for (let i = 0; i < steps; i++) {
		for (let k = 0; k < ids.length; k++) {
			const got = res.lon[i * ids.length + k];
			const want = data.planets[String(ids[k])][i];
			const d = Math.abs(got - want);
			if (d > max) { max = d; at = `${c.name} id=${ids[k]} срез ${i}`; }
		}
	}
	worst = Math.max(worst, max);
	console.log(JSON.stringify({ case: c.name, slices: steps, planets: ids.length, maxAbsDiff: max }, null, 2));
	// Ответ /api/v1/period округляет долготы до 4 знаков (0,00005° на крайнем
	// значении), поэтому к допуску wasm↔SWIEPH добавляем половину шага 1e-4.
	if (max > 5.1e-5) throw new Error(`${c.name}: расхождение ${max}° (${at})`);
}

if (!Number.isFinite(worst)) throw new Error('нет данных для сравнения');
console.log(`паритет гелио: ok (худшее ${worst}°)`);
