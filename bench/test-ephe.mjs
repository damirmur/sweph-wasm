/**
 * test-ephe.mjs — проверка старта без sweph.data, режимов lite/full и шва.
 *
 *   node bench/test-ephe.mjs
 *
 * 1. Свежий wasm считает без файлов (Moshier, фактический флаг из C).
 * 2. После установки sepl+semo тот же момент считается по SWIEPH; Луна
 *    отличается от Moshier (точность), остальные тела тоже.
 * 3. Инъекция во время длинного period (с yield между пачками) ждёт конца
 *    периода: внутри периода нет смеси Moshier/.se1, установка после.
 * 4. seas_18.se1 не требуется для планет 0..10,12; Хирон без seas — ошибка.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import createModule from '../dist/sweph.mjs';
import { createSweph, DEFAULT_PLANETS, epheModeFromFlags } from '../src/sweph.js';
import { computeSynastry } from '../src/astro.js';
import { loadEpheFiles } from './ephe.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const makeOptions = () => ({ locateFile: (p) => path.join(root, 'dist', p) });
const fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };

async function fresh() {
	return createSweph(createModule, { ephePath: '/ephe', moduleOptions: makeOptions() });
}

const swe = await fresh();
const jd = swe.utcToJd({ year: 2026, month: 1, day: 1 });
const lite = swe.natal({ jd, lat: 55.75, lon: 37.61 });
check(lite.flags && epheModeFromFlags(lite.flags) === 'moseph',
	`lite должен считать по Moshier, фактические флаги ${lite.flags} (${epheModeFromFlags(lite.flags)})`);
check(lite.flags & 4 && !(lite.flags & 2), `lite: ожидался только MOSEPH, флаги ${lite.flags}`);
// computeSynastry зовёт swe.position(jd, -1) (SE_ECL_NUT) — маска не должна
// переключиться на SWIEPH из-за служебного тела.
computeSynastry(swe, { jd1: jd, jd2: jd + 1, lat1: 55.75, lon1: 37.61 });
check(swe.lastMode === 'moseph',
	`синастрия lite: ожидался Moshier после SE_ECL_NUT, получено ${swe.lastMode} (${swe.lastFlags})`);

const files = loadEpheFiles();
await swe.installEphemeris(files);
const full = swe.natal({ jd, lat: 55.75, lon: 37.61 });
check(epheModeFromFlags(full.flags) === 'swieph',
	`full должен считать по SWIEPH, фактические флаги ${full.flags} (${epheModeFromFlags(full.flags)})`);
check(full.flags & 2 && !(full.flags & 4), `full: ожидался только SWIEPH, флаги ${full.flags}`);
const moonDelta = Math.abs(full.planets[1].lon - lite.planets[1].lon);
check(moonDelta > 1e-5 && moonDelta < 0.01, `Луна lite/full: Δ=${moonDelta}° вне ожидаемого диапазона`);

// seas_18.se1 нет: 12 клиентских тел считаются по SWIEPH, Хирон недоступен.
const planetsRes = await swe.period({ startJd: jd, steps: 2, planets: DEFAULT_PLANETS });
check(epheModeFromFlags(planetsRes.flags) === 'swieph', `period без seas: ${planetsRes.flags}`);
let chironFailed = false;
try { swe.position(jd, 15); } catch (e) { chironFailed = true; }
check(chironFailed, 'Хирон (id=15) без seas_18.se1 должен падать, а не давать SWIEPH');

// Шов: длинный period в lite с signal (yield между пачками), и параллельно
// просим installEphemeris — файлы должны появиться только после конца периода.
const sweSeam = await fresh();
const ac = new AbortController();
let sawInjectedDuringPeriod = false;
const periodP = sweSeam.period({
	startJd: jd, stepDays: 1, steps: 120, chunkSteps: 5,
	planets: DEFAULT_PLANETS, signal: ac.signal,
	onProgress: () => {
		if (sweSeam.hasEphemeris('sepl_18.se1') || sweSeam.hasEphemeris('semo_18.se1')) {
			sawInjectedDuringPeriod = true;
		}
	},
});
const installP = sweSeam.installEphemeris(files);
const seamRes = await periodP;
check(!sawInjectedDuringPeriod, 'инъекция прошла во время period (шов)');
check(epheModeFromFlags(seamRes.flags) === 'moseph',
	`period во время ожидания инъекции должен быть полностью Moshier, флаги ${seamRes.flags}`);
await installP;
check(sweSeam.hasEphemeris('sepl_18.se1') && sweSeam.hasEphemeris('semo_18.se1'),
	'после конца периода файлы не установились');
const after = await sweSeam.period({ startJd: jd, steps: 2, planets: DEFAULT_PLANETS });
check(epheModeFromFlags(after.flags) === 'swieph',
	`period после инъекции должен быть SWIEPH, флаги ${after.flags}`);
check(sweSeam.installedEphemeris.length === 2,
	`ожидалось 2 установленных файла, есть: ${sweSeam.installedEphemeris.join(',')}`);

// Гелио после инъекции — тоже SWIEPH (и без смеси).
const helio = await swe.period({ startJd: jd, steps: 2, planets: [1, 2, 3, 4, 5, 6, 7, 8, 9], flag: 2 | 8 | 256 });
check(epheModeFromFlags(helio.flags) === 'swieph', `гелио полный: флаги ${helio.flags}`);

// Обратный порядок: installEphemeris вызван раньше period в той же задаче —
// период всё равно должен увидеть только Moshier, файлы появятся после него.
const sweRev = await fresh();
const acRev = new AbortController();
let sawInjectedRev = false;
const installRev = sweRev.installEphemeris(files);
const periodRev = sweRev.period({
	startJd: jd, stepDays: 1, steps: 120, chunkSteps: 5,
	planets: DEFAULT_PLANETS, signal: acRev.signal,
	onProgress: () => {
		if (sweRev.hasEphemeris('sepl_18.se1') || sweRev.hasEphemeris('semo_18.se1')) sawInjectedRev = true;
	},
});
const revRes = await periodRev;
check(!sawInjectedRev, 'обратный порядок: инъекция прошла во время period (шов)');
check(epheModeFromFlags(revRes.flags) === 'moseph',
	`обратный порядок: period должен быть Moshier, флаги ${revRes.flags}`);
await installRev;
const revAfter = await sweRev.period({ startJd: jd, steps: 1, planets: [1] });
check(epheModeFromFlags(revAfter.flags) === 'swieph', `обратный порядок: после инъекции ${revAfter.flags}`);

if (fails.length) {
	for (const f of fails) console.error('ПРОВАЛ:', f);
	process.exit(1);
}
console.log(JSON.stringify({
	ok: true,
	liteFlags: lite.flags,
	fullFlags: full.flags,
	moonDeltaDeg: moonDelta,
	seamFlags: seamRes.flags,
	afterFlags: after.flags,
	helioFlags: helio.flags,
}));
process.exit(0);
