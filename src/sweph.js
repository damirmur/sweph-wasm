/**
 * sweph.js — обёртка над wasm-сборкой Swiss Ephemeris.
 *
 * Задача: считать позиции планет за период пачками, без JSON на каждый шаг.
 * C-цикл пишет в типизированные массивы, JS только выделяет память и копирует
 * результат. Пачки (chunkSteps) дают прогресс и отмену между вызовами.
 *
 *   import createModule from '../dist/sweph.mjs';
 *   import { createSweph } from './sweph.js';
 *   const swe = await createSweph(createModule);
 *   const res = await swe.period({ startJd, steps: 365, planets: [0, 1, 2] });
 *
 * Единицы: jd — юлианская дата UT, шаг — сутки, долготы/скорости — градусы.
 */

/** Биты эфемерид в фактических флагах swe_calc_ut (как в swephexp.h). */
export const SEFLG_SWIEPH = 2;
export const SEFLG_MOSEPH = 4;
export const SEFLG_JPLEPH = 1;
export const SEFLG_EPHMASK = SEFLG_SWIEPH | SEFLG_MOSEPH | SEFLG_JPLEPH;

/** Режим по фактическим флагам из C: swieph / moseph / mixed / none. */
export function epheModeFromFlags(flags) {
	const bits = (Number(flags) || 0) & SEFLG_EPHMASK;
	if (bits === SEFLG_SWIEPH) return 'swieph';
	if (bits === SEFLG_MOSEPH) return 'moseph';
	if (bits === (SEFLG_SWIEPH | SEFLG_MOSEPH)) return 'mixed';
	if (bits === SEFLG_JPLEPH) return 'jpleph';
	return 'none';
}

/** Виды затмений по коду C (см. eclipse_kind_code в astro_wasm.c). */
export const ECLIPSE_KINDS = Object.freeze({
	1: 'total',
	2: 'annular',
	3: 'hybrid',
	4: 'partial',
	5: 'penumbral',
});

/** Идентификаторы планет Swiss Ephemeris (совпадают с pkg/astro). */
export const PLANETS = Object.freeze({	sun: 0,
	moon: 1,
	mercury: 2,
	venus: 3,
	mars: 4,
	jupiter: 5,
	saturn: 6,
	uranus: 7,
	neptune: 8,
	pluto: 9,
	node: 10,
	lilith: 12,
});

/** Рабочий набор по умолчанию — 12 тел, как в astro-core. */
export const DEFAULT_PLANETS = Object.freeze([
	PLANETS.sun, PLANETS.moon, PLANETS.mercury, PLANETS.venus, PLANETS.mars,
	PLANETS.jupiter, PLANETS.saturn, PLANETS.uranus, PLANETS.neptune,
	PLANETS.pluto, PLANETS.node, PLANETS.lilith,
]);

const HOURS_PER_DAY = 24;

// Уступка событийному циклу между пачками расчёта: нужна для прогресса и
// отмены. setTimeout(0) в фоновой вкладке Chromium тротлится до ~1 с на
// вызов, из-за чего длинный период считался бы в разы дольше; scheduler.yield
// и MessageChannel этого ограничения не имеют.
const yieldWaiters = new Map();
let yieldSeq = 0;
let yieldChannel = null;

function yieldToUI() {
	// В worker и Node нет window: там setTimeout(0) не троттлится фоновой
	// вкладкой и надёжно отдаёт очередь сообщениям cancel; в главном потоке
	// браузера используем scheduler.yield/MessageChannel (setTimeout в
	// фоновой вкладке Chromium растягивается до ~1 с).
	if (typeof window === 'undefined') {
		return new Promise((resolve) => setTimeout(resolve, 0));
	}
	if (typeof globalThis.scheduler === 'object' && typeof globalThis.scheduler.yield === 'function') {
		return globalThis.scheduler.yield();
	}
	if (typeof MessageChannel !== 'function') {
		return new Promise((resolve) => setTimeout(resolve, 0));
	}
	if (!yieldChannel) {
		yieldChannel = new MessageChannel();
		yieldChannel.port1.onmessage = (e) => {
			const resolve = yieldWaiters.get(e.data);
			if (resolve) {
				yieldWaiters.delete(e.data);
				resolve();
			}
		};
	}
	const id = ++yieldSeq;
	return new Promise((resolve) => {
		yieldWaiters.set(id, resolve);
		yieldChannel.port2.postMessage(id);
	});
}

/** Пишет C-строку в память модуля, возвращает указатель (освобождать вручную). */
function writeCString(mod, value) {
	const bytes = new TextEncoder().encode(String(value) + '\0');
	const ptr = mod._malloc(bytes.length);
	mod.HEAPU8.set(bytes, ptr);
	return ptr;
}

/** Копирует C-строку из памяти модуля. */
function readCString(mod, ptr, maxLen = 256) {
	const bytes = new Uint8Array(mod.HEAPU8.buffer, ptr, maxLen);
	let end = bytes.indexOf(0);
	if (end < 0) end = maxLen;
	return new TextDecoder().decode(bytes.subarray(0, end));
}

/**
 * Создаёт обёртку.
 * @param {Function} factory — эмскриптеновский модуль (default export dist/sweph.mjs)
 * @param {{ephePath?: string, chunkSteps?: number}} [opts]
 */
export async function createSweph(factory, opts = {}) {
	// Копия опций: Emscripten дописывает в переданный объект Module/HEAPU8 и
	// при повторном использовании одного объекта два модуля стали бы одним.
	const mod = await factory({ ...(opts.moduleOptions ?? {}) });
	const ephePath = opts.ephePath ?? '/ephe';
	const defaultChunk = opts.chunkSteps ?? 64;

	const pathPtr = writeCString(mod, ephePath);
	mod._astro_init(pathPtr);
	mod._free(pathPtr);

	const versionPtr = mod._malloc(256);
	mod._astro_version(versionPtr);
	const version = readCString(mod, versionPtr);
	mod._free(versionPtr);

	// Состояние эфемерид и шов инъекции. Счётчик activeCalcs держит период
	// целиком (включая паузы между пачками): файлы .se1 пишутся в MEMFS только
	// когда ни один расчёт не идёт, иначе один расчёт смешал бы Moshier и .se1.
	const installed = new Set();
	let activeCalcs = 0;
	let idleWaiters = [];
	let pendingInstall = Promise.resolve();
	let lastFlags = 0;

	function beginCalc() {
		activeCalcs++;
	}
	function endCalc() {
		activeCalcs--;
		if (activeCalcs === 0 && idleWaiters.length) {
			const list = idleWaiters;
			idleWaiters = [];
			list.forEach((resolve) => resolve());
		}
	}
	function waitIdle() {
		if (activeCalcs === 0) return Promise.resolve();
		return new Promise((resolve) => idleWaiters.push(resolve));
	}
	function readLastFlags() {
		return (mod._astro_last_flags ? mod._astro_last_flags() : 0) >>> 0;
	}
	function setLastFlags(flags) {
		lastFlags = (flags >>> 0) & 0xffffffff;
		return lastFlags;
	}
	function markFlags(flags) {
		return setLastFlags(flags);
	}

	function ephePathFor(name) {
		const clean = String(name).replace(/^.*[\\/]/, '');
		if (!clean || clean === '.' || clean === '..' || clean.includes('..')) {
			throw new Error('installEphemeris: некорректное имя файла ' + name);
		}
		return ephePath.replace(/\/+$/, '') + '/' + clean;
	}

	function writeEpheSync(name, data) {
		const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
		const path = ephePathFor(name);
		const pathPtr = writeCString(mod, path);
		const dataPtr = mod._malloc(bytes.byteLength || 1);
		let rc = -1;
		try {
			if (bytes.byteLength) mod.HEAPU8.set(bytes, dataPtr);
			rc = mod._astro_write_ephe(pathPtr, dataPtr, bytes.byteLength);
		} finally {
			mod._free(dataPtr);
			mod._free(pathPtr);
		}
		if (rc !== 0) throw new Error('installEphemeris: не удалось записать ' + name + ' (код ' + rc + ')');
		return path;
	}

	function removeEpheSync(name) {
		try {
			const pathPtr = writeCString(mod, ephePathFor(name));
			try { mod._astro_remove_ephe(pathPtr); } finally { mod._free(pathPtr); }
		} catch (e) { /* откат не должен маскировать исходную ошибку */ }
	}

	function normalizeEpheFiles(files) {
		const entries = [];
		if (!files) return entries;
		if (Array.isArray(files)) {
			for (const item of files) {
				if (!item || typeof item !== 'object' || !item.name) {
					throw new Error('installEphemeris: ожидается { name, data }');
				}
				entries.push([item.name, item.data ?? item.bytes]);
			}
			return entries;
		}
		for (const [name, data] of Object.entries(files)) entries.push([name, data]);
		return entries;
	}

	/**
	 * Установка эфемерид в MEMFS между расчётами. Пишет файлы синхронно после
	 * ожидания, пока завершатся все начатые расчёты (period держит счётчик до
	 * последней пачки). Возвращает имена установленных файлов.
	 */
	function installEphemeris(files) {
		const entries = normalizeEpheFiles(files);
		if (!entries.length) return Promise.resolve([]);
		const job = pendingInstall.then(async () => {
			// Цикл, а не один waitIdle: между разрешением ожидания и этой
			// микрозадачей мог стартовать новый период (activeCalcs снова > 0).
			while (activeCalcs > 0) await waitIdle();
			const written = [];
			try {
				for (const [name, data] of entries) {
					writeEpheSync(name, data);
					written.push(String(name).replace(/^.*[\\/]/, ''));
				}
				for (const name of written) installed.add(name);
				return written;
			} catch (err) {
				for (const name of written) removeEpheSync(name);
				throw err;
			}
		});
		pendingInstall = job.catch(() => {});
		return job;
	}

	/** UTC → юлианская дата UT (leap seconds считает сам SE). */
	function utcToJd({ year, month, day, hour = 0, minute = 0, second = 0 }) {
		const jd = mod._astro_utc_to_jd(year, month, day, hour, minute, second);
		if (!(jd > 0)) throw new Error('astro_utc_to_jd: некорректная дата');
		return jd;
	}

	/** Дома и углы. Возвращает {cusps: Float64Array(13), ascmc: Float64Array(10)}. */
	function houses({ jd, lat, lon, hsys = 'P' }) {
		const cuspsPtr = mod._malloc(13 * 8);
		const ascmcPtr = mod._malloc(10 * 8);
		try {
			const code = typeof hsys === 'string' ? hsys.charCodeAt(0) : hsys;
			const r = mod._astro_houses(jd, lat, lon, code, cuspsPtr, ascmcPtr);
			if (r < 0) throw new Error('astro_houses: код ' + r);
			return {
				cusps: mod.HEAPF64.slice(cuspsPtr >> 3, (cuspsPtr >> 3) + 13),
				ascmc: mod.HEAPF64.slice(ascmcPtr >> 3, (ascmcPtr >> 3) + 10),
			};
		} finally {
			mod._free(cuspsPtr);
			mod._free(ascmcPtr);
		}
	}

	// Буферы для одиночных вызовов (уточнение точных аспектов): выделяем один
	// раз, чтобы золотое сечение не аллоцировало память на каждой итерации.
	const posIdsPtr = mod._malloc(4);
	const posLonPtr = mod._malloc(8);
	const posLatPtr = mod._malloc(8);
	const posSpeedPtr = mod._malloc(8);

	/** Позиция одной планеты на моменте jd (без домов). */
	function position(jd, id, flag = 0) {
		mod.HEAP32[posIdsPtr >> 2] = id;
		beginCalc();
		let r;
		try {
			r = mod._astro_positions(jd, posIdsPtr, 1, flag, posLonPtr, posLatPtr, posSpeedPtr);
			markFlags(readLastFlags());
		} finally { endCalc(); }
		if (r < 0) throw new Error('astro_positions: код ' + r);
		return {
			lon: mod.HEAPF64[posLonPtr >> 3],
			lat: mod.HEAPF64[posLatPtr >> 3],
			speed: mod.HEAPF64[posSpeedPtr >> 3],
			flags: lastFlags,
		};
	}

	// Буферы для пачки планет на одном моменте (календарь: 12 планет за час).
	// Выделены один раз: часовой проход года — ~8,9 тыс. вызовов, аллокаций 0.
	const posManyMax = 16;
	const posManyIdsPtr = mod._malloc(posManyMax * 4);
	const posManyLatPtr = mod._malloc(posManyMax * 8);
	const posManyLonPtr = mod._malloc(posManyMax * 8);
	const posManySpeedPtr = mod._malloc(posManyMax * 8);

	/**
	 * Позиции пачки планет на одном моменте в готовые массивы: lonOut/speedOut
	 * получают по ids.length значений с индекса offset. Один переход JS↔wasm
	 * на момент вместо вызова на каждую планету.
	 */
	function positions(jd, ids, lonOut, speedOut, offset = 0, flag = 0) {
		const n = ids.length;
		if (n > posManyMax) throw new Error('positions: слишком много планет (' + n + ')');
		if (offset < 0 || offset + n > lonOut.length || offset + n > speedOut.length) {
			throw new Error('positions: буфер меньше, чем планет (offset=' + offset + ', n=' + n + ')');
		}
		const idsBase = posManyIdsPtr >> 2;
		const heap32 = mod.HEAP32;
		for (let i = 0; i < n; i++) heap32[idsBase + i] = ids[i];
		beginCalc();
		let r;
		try {
			r = mod._astro_positions(jd, posManyIdsPtr, n, flag, posManyLonPtr, posManyLatPtr, posManySpeedPtr);
			markFlags(readLastFlags());
		} finally { endCalc(); }
		if (r < 0) throw new Error('astro_positions: код ' + r);
		const heap64 = mod.HEAPF64;
		const lonBase = posManyLonPtr >>> 3;
		const speedBase = posManySpeedPtr >>> 3;
		for (let i = 0; i < n; i++) {
			lonOut[offset + i] = heap64[lonBase + i];
			speedOut[offset + i] = heap64[speedBase + i];
		}
		return lastFlags;
	}

	// Буфер результата astro_eclipse: JD максимума, долготы Солнца и Луны,
	// unix-ms UTC (4 double). Выделен один раз: затмений в году единицы.
	const eclipseOutPtr = mod._malloc(4 * 8);

	/**
	 * Ближайшее затмение после jd (UT): lunar=false — солнечное, true — лунное.
	 * Возвращает null (нет/ошибка поиска SE) или
	 * {kind, jd, sunLon, moonLon, ms}. kind — строка из ECLIPSE_KINDS.
	 */
	function eclipseNext(lunar, jd, flag = 0) {
		beginCalc();
		let r;
		try {
			r = mod._astro_eclipse(lunar ? 1 : 0, jd, flag, eclipseOutPtr);
		} finally { endCalc(); }
		if (r < 0) throw new Error('astro_eclipse: код ' + r);
		if (r === 0) return null;
		const kind = ECLIPSE_KINDS[r];
		if (!kind) throw new Error('astro_eclipse: неизвестный вид ' + r);
		const heap = mod.HEAPF64;
		const base = eclipseOutPtr >>> 3;
		return {
			kind,
			jd: heap[base],
			sunLon: heap[base + 1],
			moonLon: heap[base + 2],
			ms: heap[base + 3],
		};
	}

	/**
	 * Позиции для произвольного набора моментов: jdArr и idsArr одной длины,
	 * idsArr[i] — планета для jdArr[i]. Один переход в wasm на все точки:
	 * exact-поиски и часовой проход календаря.
	 */
	function positionsSeries(jdArr, idsArr, flag = 0) {
		const n = jdArr.length;
		if (!n) return { lon: new Float64Array(0), lat: new Float64Array(0), speed: new Float64Array(0) };
		if (idsArr.length !== n) throw new Error('positionsSeries: длины jd и ids не совпадают');
		const jdPtr = mod._malloc(n * 8);
		const idsPtr = mod._malloc(n * 4);
		const lonPtr = mod._malloc(n * 8);
		const latPtr = mod._malloc(n * 8);
		const speedPtr = mod._malloc(n * 8);
		beginCalc();
		try {
			mod.HEAPF64.set(jdArr, jdPtr >> 3);
			mod.HEAP32.set(idsArr instanceof Int32Array ? idsArr : Int32Array.from(idsArr), idsPtr >> 2);
			const r = mod._astro_positions_series(jdPtr, idsPtr, n, flag, lonPtr, latPtr, speedPtr);
			markFlags(readLastFlags());
			if (r < 0) throw new Error('astro_positions_series: код ' + (-r));
			const copy = (ptr) => mod.HEAPF64.slice(ptr >> 3, (ptr >> 3) + n);
			return { lon: copy(lonPtr), lat: copy(latPtr), speed: copy(speedPtr), flags: lastFlags };
		} finally {
			mod._free(jdPtr);
			mod._free(idsPtr);
			mod._free(lonPtr);
			mod._free(latPtr);
			mod._free(speedPtr);
			endCalc();
		}
	}

	/** Номер дома для готовой позиции (синастрия: планеты второй карты в домах первой). */
	function housePos({ armc, lat, eps, hsys = 'P', lon, planetLat = 0 }) {
		const code = typeof hsys === 'string' ? hsys.charCodeAt(0) : hsys;
		return mod._astro_house_pos(armc, lat, eps, code, lon, planetLat);
	}

	/** Натальная карта: куспиды, углы, планеты с номерами домов. */
	function natal({ jd, lat, lon, hsys = 'P', planets = DEFAULT_PLANETS }) {
		const ids = Array.from(planets);
		const n = ids.length;
		const cuspsPtr = mod._malloc(13 * 8);
		const ascmcPtr = mod._malloc(10 * 8);
		const idsPtr = mod._malloc(n * 4);
		const lonPtr = mod._malloc(n * 8);
		const latPtr = mod._malloc(n * 8);
		const speedPtr = mod._malloc(n * 8);
		const housePtr = mod._malloc(n * 4);
		beginCalc();
		try {
			mod.HEAP32.set(Int32Array.from(ids), idsPtr >> 2);
			const code = typeof hsys === 'string' ? hsys.charCodeAt(0) : hsys;
			const r = mod._astro_natal(jd, lat, lon, code, idsPtr, n, cuspsPtr, ascmcPtr, lonPtr, latPtr, speedPtr, housePtr);
			markFlags(readLastFlags());
			if (r !== 0) throw new Error('astro_natal: код ' + r);
			const lonView = mod.HEAPF64;
			const houseView = mod.HEAP32;
			const points = ids.map((id, i) => ({
				id,
				lon: lonView[(lonPtr >> 3) + i],
				lat: lonView[(latPtr >> 3) + i],
				speed: lonView[(speedPtr >> 3) + i],
				house: houseView[(housePtr >> 2) + i],
			}));
			return {
				cusps: lonView.slice(cuspsPtr >> 3, (cuspsPtr >> 3) + 13),
				ascmc: lonView.slice(ascmcPtr >> 3, (ascmcPtr >> 3) + 10),
				planets: points,
				flags: lastFlags,
			};
		} finally {
			mod._free(cuspsPtr);
			mod._free(ascmcPtr);
			mod._free(idsPtr);
			mod._free(lonPtr);
			mod._free(latPtr);
			mod._free(speedPtr);
			mod._free(housePtr);
			endCalc();
		}
	}

	/**
	 * Позиции планет за период.
	 * @param {object} p
	 * @param {number} p.startJd — юлианская дата первого среза
	 * @param {number} [p.stepDays=1] — шаг в сутках (1/24 = час)
	 * @param {number} p.steps — число срезов
	 * @param {number[]} [p.planets] — ids SE
	 * @param {number} [p.flag=0] — флаги SE (0 — SWIEPH|SPEED, +SEFLG_HELCTR — гелио)
	 * @param {number} [p.chunkSteps] — размер пачки (прогресс/отмена)
	 * @param {(p:{done:number,total:number})=>void} [p.onProgress]
	 * @param {AbortSignal} [p.signal]
	 * @returns {Promise<{lon:Float64Array,lat:Float64Array,speed:Float64Array,steps:number,planets:number[]}>}
	 */
	async function period({
		startJd, stepDays = 1, steps, planets = DEFAULT_PLANETS, flag = 0,
		chunkSteps = defaultChunk, onProgress, signal,
	}) {
		if (!(steps > 0)) throw new Error('period: steps должен быть > 0');
		const ids = Array.from(planets);
		const nIds = ids.length;
		if (!nIds) throw new Error('period: пустой список планет');

		const lon = new Float64Array(steps * nIds);
		const lat = new Float64Array(steps * nIds);
		const speed = new Float64Array(steps * nIds);

		const idsPtr = mod._malloc(nIds * 4);
		mod.HEAP32.set(Int32Array.from(ids), idsPtr >> 2);
		let flags = 0;
		beginCalc();

		try {
			for (let offset = 0; offset < steps; offset += chunkSteps) {
				if (signal?.aborted) {
					const err = new Error('period: отменено');
					err.name = 'AbortError';
					throw err;
				}
				const n = Math.min(chunkSteps, steps - offset);
				const size = n * nIds;
				const lonPtr = mod._malloc(size * 8);
				const latPtr = mod._malloc(size * 8);
				const speedPtr = mod._malloc(size * 8);
				try {
					const r = mod._astro_period(
						startJd + offset * stepDays, stepDays, n,
						idsPtr, nIds, flag, lonPtr, latPtr, speedPtr,
					);
					flags |= readLastFlags();
					if (r < 0) throw new Error('astro_period: сбой на элементе ' + (-r));
					lon.set(mod.HEAPF64.slice(lonPtr >> 3, (lonPtr >> 3) + size), offset * nIds);
					lat.set(mod.HEAPF64.slice(latPtr >> 3, (latPtr >> 3) + size), offset * nIds);
					speed.set(mod.HEAPF64.slice(speedPtr >> 3, (speedPtr >> 3) + size), offset * nIds);
				} finally {
					mod._free(lonPtr);
					mod._free(latPtr);
					mod._free(speedPtr);
				}
				onProgress?.({ done: offset + n, total: steps });
				// Уступаем событийному циклу, чтобы воркер успел принять 'cancel'
				// и UI — прогресс. Без signal не уступаем: это чистый замер.
				if (signal) await yieldToUI();
			}
		} finally {
			mod._free(idsPtr);
			endCalc();
		}

		setLastFlags(flags);
		return { lon, lat, speed, steps, planets: ids, flags: lastFlags };
	}

	const api = {
		version, utcToJd, houses, position, positions, positionsSeries, housePos, natal, period,
		eclipseNext, eclipseKinds: ECLIPSE_KINDS,
		hoursPerDay: HOURS_PER_DAY,
		installEphemeris,
		removeEphemeris(name) {
			const clean = String(name).replace(/^.*[\\/]/, '');
			removeEpheSync(clean);
			installed.delete(clean);
		},
		hasEphemeris(name) {
			return installed.has(String(name).replace(/^.*[\\/]/, ''));
		},
		get installedEphemeris() {
			return Array.from(installed);
		},
		get lastFlags() {
			return lastFlags;
		},
		get lastMode() {
			return epheModeFromFlags(lastFlags);
		},
		get activeCalculations() {
			return activeCalcs;
		},
	};
	return api;
}
