/**
 * bench.js — стенд для замера wasm-расчётов в браузере.
 * Playwright вызывает window.runBench / window.runWorkerBench.
 */
import createModule from '../dist/sweph.mjs';
import { createSweph, DEFAULT_PLANETS } from '../src/sweph.js';
import { computeNatal, computeNatalPeriod, jdFromMs } from '../src/astro.js';
import { createCalendarClient } from '../src/calendar.js';

const EPHE_FILES = ['sepl_18.se1', 'semo_18.se1'];
let epheFilesPromise = null;
function epheFiles() {
	if (!epheFilesPromise) {
		epheFilesPromise = Promise.all(EPHE_FILES.map(async (name) => {
			const r = await fetch('/ephe/' + name);
			if (!r.ok) throw new Error('ephe ' + name + ': ' + r.status);
			return [name, await r.arrayBuffer()];
		})).then((entries) => Object.fromEntries(entries)).catch((err) => {
			epheFilesPromise = null;
			throw err;
		});
	}
	return epheFilesPromise;
}

const engines = new Map();
function engine(mode = 'full') {
	if (!engines.has(mode)) {
		// locateFile обязателен: по умолчанию emscripten ищет .wasm рядом
		// со страницей (/web/), а он лежит в /dist/.
		const p = createSweph(createModule, {
			ephePath: '/ephe', moduleOptions: { locateFile: (f) => '/dist/' + f },
		}).then(async (swe) => {
			if (mode === 'full') await swe.installEphemeris(await epheFiles());
			return swe;
		}).catch((err) => {
			engines.delete(mode);
			throw err;
		});
		engines.set(mode, p);
	}
	return engines.get(mode);
}
function swe() { return engine('full'); }
function sweLite() { return engine('lite'); }

function median(values) {
	const a = [...values].sort((x, y) => x - y);
	const m = Math.floor(a.length / 2);
	return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Прямой расчёт в главном потоке (чистое время C-цикла + копирование). */
window.runBench = async ({ years = 1, stepDays = 1, planets = DEFAULT_PLANETS, chunkSteps = 64, repeats = 1 } = {}) => {
	const s = await swe();
	const steps = Math.round((years * 365.25) / stepDays);
	const startJd = s.utcToJd({ year: 2026, month: 1, day: 1 });
	const runs = [];
	let checksum = 0;
	for (let i = 0; i < repeats; i++) {
		const t0 = performance.now();
		const res = await s.period({ startJd, stepDays, steps, planets, chunkSteps });
		runs.push(performance.now() - t0);
		checksum = res.lon[0] + res.lon[res.lon.length - 1];
	}
	return {
		years, stepDays, steps, planets: planets.length, repeats,
		ms: median(runs), runs, checksum, version: s.version,
	};
};

/** Расчёт в Web Worker: прогресс и отмена. */
window.runWorkerBench = async ({ years = 1, stepDays = 1, planets = DEFAULT_PLANETS, chunkSteps = 64 } = {}) => {
	const s = await swe();
	const steps = Math.round((years * 365.25) / stepDays);
	const startJd = s.utcToJd({ year: 2026, month: 1, day: 1 });

	const worker = new Worker('/web/worker.js', { type: 'module' });
	try {
		await new Promise((resolve, reject) => {
			worker.onmessage = (ev) => {
				if (ev.data?.type === 'ready') resolve(ev.data);
				else if (ev.data?.type === 'error') reject(new Error(ev.data.message));
			};
			worker.postMessage({ type: 'init' });
		});

		const result = await new Promise((resolve, reject) => {
			let progress = 0;
			worker.onmessage = (ev) => {
				const m = ev.data;
				if (m.type === 'progress') progress++;
				else if (m.type === 'done') resolve({ ms: m.ms, progress, version: s.version });
				else if (m.type === 'error') reject(new Error(m.message));
			};
			worker.postMessage({ type: 'calc', id: 1, startJd, stepDays, steps, planets, chunkSteps });
		});
		return { years, steps, planets: planets.length, ...result };
	} finally {
		worker.terminate();
	}
};

/** Проверка отмены: стартуем длинный расчёт и отменяем после первого прогресса. */
window.runCancelBench = async ({ years = 10, stepDays = 1, planets = DEFAULT_PLANETS, chunkSteps = 32 } = {}) => {
	const s = await swe();
	const steps = Math.round((years * 365.25) / stepDays);
	const startJd = s.utcToJd({ year: 2026, month: 1, day: 1 });
	const worker = new Worker('/web/worker.js', { type: 'module' });
	try {
		await new Promise((resolve, reject) => {
			worker.onmessage = (ev) => {
				if (ev.data?.type === 'ready') resolve();
				else if (ev.data?.type === 'error') reject(new Error(ev.data.message));
			};
			worker.postMessage({ type: 'init' });
		});
		return await new Promise((resolve, reject) => {
			let sent = false;
			worker.onmessage = (ev) => {
				const m = ev.data;
				if (m.type === 'progress' && !sent) {
					sent = true;
					worker.postMessage({ type: 'cancel', id: 7 });
				} else if (m.type === 'error') {
					resolve({ cancelled: m.name === 'AbortError', name: m.name, afterChunks: m.done ?? null });
				} else if (m.type === 'done') {
					reject(new Error('отмена не сработала: расчёт завершился'));
				}
			};
			worker.postMessage({ type: 'calc', id: 7, startJd, stepDays, steps, planets, chunkSteps });
		});
	} finally {
		worker.terminate();
	}
};

/** Полный natal-period: натал + транзиты + события enter/exact/leave. */
window.runNatalPeriodBench = async ({ years = 1, stepHours = 24, maxOrb = 1, planets, refine = 'golden' } = {}) => {
	const s = await swe();
	const natalMs = Date.UTC(1990, 5, 15, 12, 0, 0);
	const startMs = Date.UTC(2026, 0, 1);
	const endMs = startMs + Math.round(years * 365.25 * 86400000);
	const t0 = performance.now();
	const res = await computeNatalPeriod(s, {
		natal: { jd: jdFromMs(s, natalMs), lat: 55.75, lon: 37.61 },
		startJd: jdFromMs(s, startMs),
		endJd: jdFromMs(s, endMs),
		startMs,
		stepHours,
		maxOrb,
		transitPlanets: planets || DEFAULT_PLANETS,
		refine,
	});
	return {
		years,
		steps: res.transits.date.length,
		events: res.aspects.length,
		ms: performance.now() - t0,
		refine,
		version: s.version,
	};
};

/**
 * Замер сценария в выбранном режиме эфемерид:
 *   scenario: 'natal' | 'period' | 'calendar'; mode: 'lite' (Moshier) | 'full' (SWIEPH).
 * Возвращает медиану мс (кроме календаря — один прогон, год 2030) и число событий.
 */
window.runModeBench = async ({ scenario = 'natal', mode = 'full', years = 1, refine = 'newton', repeats = 1 } = {}) => {
	const s = mode === 'full' ? await swe() : await sweLite();
	const natalMs = Date.UTC(1990, 4, 15, 11, 30);
	if (scenario === 'natal') {
		const runs = [];
		let chart = null;
		for (let i = 0; i < Math.max(1, repeats); i++) {
			const t0 = performance.now();
			chart = computeNatal(s, { jd: jdFromMs(s, natalMs), lat: 55.75, lon: 37.61 });
			runs.push(performance.now() - t0);
		}
		return {
			scenario, mode, repeats: Math.max(1, repeats), runs,
			ms: median(runs), flags: s.lastFlags, modeFromC: s.lastMode,
			moonLon: chart.planets[1].lon, events: 0, version: s.version,
		};
	}
	if (scenario === 'period') {
		const startMs = Date.UTC(2026, 0, 1);
		const endMs = Date.UTC(2026, 11, 31, 23, 59);
		const t0 = performance.now();
		const res = await computeNatalPeriod(s, {
			natal: { jd: jdFromMs(s, natalMs), lat: 55.75, lon: 37.61 },
			startJd: jdFromMs(s, startMs), endJd: jdFromMs(s, endMs),
			startMs, stepHours: 24, maxOrb: 1,
			transitPlanets: DEFAULT_PLANETS, refine,
		});
		const ms = performance.now() - t0;
		return {
			scenario, mode, years, refine, ms, events: res.aspects.length,
			flags: res.flags ?? s.lastFlags, modeFromC: s.lastMode, version: s.version,
		};
	}
	if (scenario === 'calendar') {
		const year = 2030;
		const getCalendar = createCalendarClient(s);
		const t0 = performance.now();
		const events = await getCalendar({ year, month: 0, timeZone: 'UTC' });
		const ms = performance.now() - t0;
		return {
			scenario, mode, year, ms, events: events.length,
			flags: s.lastFlags, modeFromC: s.lastMode, version: s.version,
		};
	}
	throw new Error('неизвестный сценарий ' + scenario);
};

window.benchReady = true;
document.getElementById('status').textContent = 'готов';