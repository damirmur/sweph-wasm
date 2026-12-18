/**
 * astro.js — прикладной слой над sweph.js: натал, синастрия, транзитный период.
 *
 * Порт pkg/astro (swisseph_build) на JS: те же формулы, порядок обхода и
 * структуры ответа, чтобы клиентские расчёты совпадали с /api/v1/*.
 * C-часть (sweph.js) отдаёт только позиции и дома — аспекты и события считаем
 * здесь, на типизированных массивах.
 *
 * Единицы: jd — юлианская дата UT, ms — unix-время, углы — градусы.
 */
import './patterns.js';

/** Идентификаторы планет в порядке astro-core (GetPlanetIDs). */
export const PLANET_IDS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12]);
export const DEFAULT_TRANSIT_PLANETS = PLANET_IDS;

const PLANET_NAMES = Object.freeze({
	0: 'Sun', 1: 'Moon', 2: 'Mercury', 3: 'Venus', 4: 'Mars',
	5: 'Jupiter', 6: 'Saturn', 7: 'Uranus', 8: 'Neptune', 9: 'Pluto',
	10: 'Mean Node', 12: 'Lilith',
});

/** Английские имена аспектов по углу (AspectDict). */
export const ASPECT_NAMES = Object.freeze({
	0: 'Conjunction', 30: 'Semi-sextile', 45: 'Semisquare', 60: 'Sextile',
	72: 'Quintile', 90: 'Square', 120: 'Trine', 135: 'Sesquiquadrate',
	150: 'Quincunx', 180: 'Opposition',
});

/** Словари meta ответа API — для подписей и ИИ-промптов на клиенте. */
export const ASTRO_META = Object.freeze({
	planets: {
		0: 'Sun', 1: 'Moon', 2: 'Mercury', 3: 'Venus', 4: 'Mars',
		5: 'Jupiter', 6: 'Saturn', 7: 'Uranus', 8: 'Neptune', 9: 'Pluto',
		10: 'Mean Node', 11: 'North Node', 12: 'Lilith', 13: 'Osc. Apogee',
	},
	signs: {
		0: 'Aries', 1: 'Taurus', 2: 'Gemini', 3: 'Cancer', 4: 'Leo', 5: 'Virgo',
		6: 'Libra', 7: 'Scorpio', 8: 'Sagittarius', 9: 'Capricorn', 10: 'Aquarius', 11: 'Pisces',
	},
	aspects: {
		0: 'Conjunction', 30: 'Semi-sextile', 45: 'Semisquare', 60: 'Sextile',
		72: 'Quintile', 90: 'Square', 120: 'Trine', 135: 'Sesquiquadrate',
		150: 'Quincunx', 180: 'Opposition',
	},
	houses: {
		A: 'Equal (from Asc)', B: 'Alcabitius', C: 'Campanus', D: 'Equal (from MC)',
		E: 'Equal', F: 'Carter poli-equatorial', G: 'Gauquelin sectors',
		H: 'Horizon/azimuth', I: 'Sunshine (Treindl)', i: 'Sunshine (Makransky)',
		J: 'Savard-A', K: 'Koch', L: 'Pullen SD (sinusoidal delta)', M: 'Morinus',
		N: 'Equal (1st = 0° Aries)', O: 'Porphyry', P: 'Placidus',
		Q: 'Pullen SR (sinusoidal ratio)', R: 'Regiomontanus', S: 'Sripati',
		T: 'Polich/Page (topocentric)', U: 'Krusinski-Pisa-Goelzer',
		V: 'Equal (Vehlow)', W: 'Equal (whole sign)', X: 'Axial rotation',
		Y: 'APC houses',
	},
});

/** Мажорные аспекты с орбами — как MajorAspects в pkg/astro/aspects.go. */
export const MAJOR_ASPECTS = Object.freeze([
	{ name: 'Conjunction', angle: 0, orb: 6.0 },
	{ name: 'Sextile', angle: 60, orb: 4.0 },
	{ name: 'Square', angle: 90, orb: 5.0 },
	{ name: 'Trine', angle: 120, orb: 6.0 },
	{ name: 'Opposition', angle: 180, orb: 4.0 },
]);

export const MAJOR_ASPECT_ANGLES = Object.freeze([0, 60, 90, 120, 180]);

export function planetName(id) {
	return PLANET_NAMES[id] ?? '';
}

export function aspectName(angle) {
	return ASPECT_NAMES[angle] ?? String(Math.round(angle));
}

/** Конфигурации аспектов для заданных углов и единого орба или карты
 * орбисов {угол: орб} (AspectConfigs / AspectConfigsWithOrbs). */
export function aspectConfigs(angles, orb) {
	const map = (orb && typeof orb === 'object') ? orb : null;
	return angles.map((angle) => ({
		name: aspectName(angle),
		angle,
		orb: map ? Number(map[angle] ?? map[String(angle)] ?? 0) : orb,
	}));
}

function configsFor({ angles = null, maxOrb = null, orbMap = null } = {}) {
	if (orbMap && typeof orbMap === 'object') {
		const list = angles && angles.length ? angles : Object.keys(orbMap).map(Number).filter((n) => Number.isFinite(n));
		const cfgs = aspectConfigs(list, orbMap);
		if (maxOrb != null && Number(maxOrb) > 0) {
			const cap = Number(maxOrb);
			cfgs.forEach((c) => { if (c.orb > cap) c.orb = cap; });
		}
		return cfgs;
	}
	return null;
}

/** Кратчайшее расстояние между долготами (0..180). */
export function getShortestDiff(lon1, lon2) {
	let diff = Math.abs(lon1 - lon2);
	if (diff > 180) diff = 360 - diff;
	return diff;
}

/** Проверка аспекта по набору конфигураций (CalculateAspectWith). */
export function calculateAspectWith(lon1, lon2, configs = MAJOR_ASPECTS) {
	const diff = getShortestDiff(lon1, lon2);
	for (const cfg of configs) {
		const exactDiff = Math.abs(diff - cfg.angle);
		if (exactDiff <= cfg.orb) return { name: cfg.name, angle: cfg.angle, orb: exactDiff };
	}
	return null;
}

/** Проверка мажорного аспекта (CalculateAspect). */
export function calculateAspect(lon1, lon2) {
	return calculateAspectWith(lon1, lon2, MAJOR_ASPECTS);
}

/** Псевдо-ID начал домов в аспектах: 101..112 (дом = id − 100). */
export const HOUSE_POINT_BASE = 100;
const HOUSE_POINT_NAMES = ['Asc', 'II', 'III', 'IC', 'V', 'VI', 'Ds', 'VIII', 'IX', 'Mc', 'XI', 'XII'];

export function housePointId(house) {
	return HOUSE_POINT_BASE + Number(house);
}

export function housePointName(house) {
	const n = Number(house);
	return (n >= 1 && n <= 12) ? HOUSE_POINT_NAMES[n - 1] : '';
}

/** Аспекты планет к выбранным началам домов (BuildAspectsToHousePoints). */
export function buildHouseAspects(planets, cusps, housePoints, { angles = null, maxOrb = null, orbMap = null, suffix1 = '', suffix2 = '' } = {}) {
	const list = [];
	if (!Array.isArray(cusps) || cusps.length !== 12 || !Array.isArray(housePoints)) return list;
	const cfgs = configsFor({ angles, maxOrb, orbMap });
	const seen = new Set();
	for (const raw of housePoints) {
		const h = Number(raw);
		if (!Number.isInteger(h) || h < 1 || h > 12 || seen.has(h)) continue;
		seen.add(h);
		const lon = Number(cusps[h - 1]);
		if (!Number.isFinite(lon)) continue;
		const cusp = { id: housePointId(h), lon };
		for (const p of planets) {
			const asp = cfgs ? calculateAspectWith(p.lon, lon, cfgs) : calculateAspect(p.lon, lon);
			if (!asp) continue;
			if (!cfgs && angles && !angles.includes(asp.angle)) continue;
			if (!cfgs && maxOrb != null && asp.orb > maxOrb) continue;
			list.push({
				planet_1_id: p.id,
				planet_2_id: cusp.id,
				planet_1: planetName(p.id) + suffix1,
				planet_2: housePointName(h) + suffix2,
				type: asp.name,
				degree: asp.orb,
				orb: asp.orb,
			});
		}
	}
	return list;
}

function sortAspects(list) {
	list.sort((a, b) => (a.planet_1_id === b.planet_1_id
		? a.planet_2_id - b.planet_2_id
		: a.planet_1_id - b.planet_1_id));
	return list;
}

/** Аспекты внутри одной карты (buildAspects). */
export function buildAspects(planets, { angles = null, maxOrb = null, orbMap = null } = {}) {
	const list = [];
	const cfgs = configsFor({ angles, maxOrb, orbMap });
	for (let i = 0; i < planets.length; i++) {
		for (let j = i + 1; j < planets.length; j++) {
			const p1 = planets[i];
			const p2 = planets[j];
			const asp = cfgs ? calculateAspectWith(p1.lon, p2.lon, cfgs) : calculateAspect(p1.lon, p2.lon);
			if (!asp) continue;
			if (!cfgs && angles && !angles.includes(asp.angle)) continue;
			if (!cfgs && maxOrb != null && asp.orb > maxOrb) continue;
			list.push({
				planet_1_id: p1.id,
				planet_2_id: p2.id,
				planet_1: planetName(p1.id),
				planet_2: planetName(p2.id),
				type: asp.name,
				degree: asp.orb,
				orb: asp.orb,
			});
		}
	}
	list.sort((a, b) => (a.planet_1_id === b.planet_1_id
		? a.planet_2_id - b.planet_2_id
		: a.planet_1_id - b.planet_1_id));
	return list;
}

/** Баланс стихий и крестов по планетам 0–9 (ComputeBalance). */
export function computeBalance(planets) {
	const elements = ['fire', 'earth', 'air', 'water'];
	const crosses = ['cardinal', 'fixed', 'mutable'];
	const out = {
		planets: [],
		elements: { fire: 0, earth: 0, air: 0, water: 0 },
		crosses: { cardinal: 0, fixed: 0, mutable: 0 },
		grid: {},
	};
	for (const el of elements) {
		out.grid[el] = {};
		for (const cr of crosses) out.grid[el][cr] = [];
	}
	for (const p of planets) {
		if (p.id < 0 || p.id > 9) continue;
		let sign = Math.trunc(p.lon / 30) % 12;
		if (sign < 0) sign += 12;
		const el = elements[sign % 4];
		const cr = crosses[sign % 3];
		out.planets.push(p.id);
		out.elements[el]++;
		out.crosses[cr]++;
		out.grid[el][cr].push(p.id);
	}
	out.planets.sort((a, b) => a - b);
	return out;
}

/** Номер дома (1–12) для долготы по куспидам 1..12 (HouseOfLongitude). */
export function houseOfLongitude(lon, cusps) {
	if (!cusps || cusps.length < 12) return 0;
	for (let h = 1; h <= 12; h++) {
		const start = cusps[h - 1];
		const end = cusps[h % 12];
		if (inClockwiseArc(lon, start, end)) return h;
	}
	return 0;
}

function inClockwiseArc(lon, start, end) {
	const s = mod360(start);
	let e = mod360(end);
	const l = mod360(lon);
	if (e <= s) e += 360;
	const ll = l < s ? l + 360 : l;
	return ll < e;
}

function mod360(v) {
	const r = v % 360;
	return r < 0 ? r + 360 : r;
}

/** Линейная интерполяция долготы по кратчайшему пути (interpLon). */
export function interpLon(a, b, f) {
	let diff = (b - a) % 360;
	if (diff > 180) diff -= 360;
	else if (diff < -180) diff += 360;
	return mod360(a + diff * f);
}

/** Минимум функции на отрезке [aMs, bMs] золотым сечением (20 итераций). */
export function goldenSectionSearch(aMs, bMs, f) {
	const resphi = 2 - (1 + Math.sqrt(5)) / 2; // 0.381966, как в Go
	let tA = aMs;
	let tB = bMs;
	let c = tA + resphi * (tB - tA);
	let d = tB - resphi * (tB - tA);
	let fc = f(c);
	let fd = f(d);
	for (let i = 0; i < 20; i++) {
		if (fc < fd) {
			tB = d;
			d = c;
			fd = fc;
			c = tA + resphi * (tB - tA);
			fc = f(c);
		} else {
			tA = c;
			c = d;
			fc = fd;
			d = tB - resphi * (tB - tA);
			fd = f(d);
		}
	}
	return Math.round((tA + tB) / 2);
}

/** JD из unix-ms с точностью до секунды — как dateToJulian в Go (секунды целые). */
export function jdFromMs(swe, ms) {
	const d = new Date(ms);
	return swe.utcToJd({
		year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
		hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
	});
}

/** RFC3339 как Go: без долей секунды, с Z или смещением пояса. */
export function formatRFC3339(ms, timeZone = 'UTC') {
	const whole = Math.floor(ms / 1000) * 1000;
	if (!timeZone || timeZone === 'UTC') {
		return new Date(whole).toISOString().replace('.000Z', 'Z');
	}
	const d = new Date(whole);
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
		hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
	}).formatToParts(d);
	const get = (t) => parts.find((p) => p.type === t)?.value;
	const y = get('year');
	const mo = get('month');
	const da = get('day');
	const hh = get('hour');
	const mi = get('minute');
	const ss = get('second');
	const asUTC = Date.UTC(Number(y), Number(mo) - 1, Number(da), Number(hh), Number(mi), Number(ss));
	const offMin = Math.round((asUTC - whole) / 60000);
	const sign = offMin >= 0 ? '+' : '-';
	const abs = Math.abs(offMin);
	const off = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
	return `${y}-${mo}-${da}T${hh}:${mi}:${ss}${off}`;
}

/** Конфигурация фигур из карты орбисов {угол: орб} (orbs.patterns). */
function patternConfigFromOrbs(orbMap) {
	if (!orbMap || typeof orbMap !== 'object') return null;
	const angles = Object.keys(orbMap).map(Number).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
	if (!angles.length) return null;
	return {
		aspectOrbs: angles.map((angle) => ({
			name: aspectName(angle),
			angle,
			orb: Number(orbMap[String(angle)] ?? orbMap[angle]) || 0,
		})),
	};
}

/** Фигуры Джонса и конфигурации аспектов (порт pkg/astro/patterns.go). */
export function computePatterns(planets, cfg) {
	const api = globalThis.AstroPatterns;
	return api
		? api.computePatterns(planets, cfg)
		: { schema: 1, jones: { type: '', span: 0, gap: 0, ambiguous: [] }, configurations: [] };
}

/** Натальная карта: позиции, дома, аспекты, баланс (ComputeNatal + ToNatalData). */
export function computeNatal(swe, { jd, lat, lon, hsys = 'P', planets = PLANET_IDS, houses = true, aspectAngles = null, maxOrb = null, orbMap = null, houseOrbMap = null, patternOrbs = null, housePoints = [] }) {
	const chart = swe.natal({ jd, lat, lon, hsys, planets });
	const points = chart.planets.map((p) => ({ id: p.id, lon: p.lon, speed: p.speed, house: houses ? p.house : 0 }));
	const cusps = houses ? Array.from(chart.cusps.slice(1, 13)) : [];
	const aspects = buildAspects(points, { angles: aspectAngles, maxOrb, orbMap });
	aspects.push(...buildHouseAspects(points, cusps, housePoints, {
		angles: aspectAngles, maxOrb, orbMap: houseOrbMap || orbMap,
	}));
	sortAspects(aspects);
	return {
		planets: points,
		cusps,
		aspects,
		balance: computeBalance(points),
		patterns: computePatterns(points, patternConfigFromOrbs(patternOrbs)),
		ascmc: Array.from(chart.ascmc),
	};
}

/** Компактный блок natal для ответа (ToNatalData). */
export function toNatalData(chart) {
	return {
		planets: chart.planets.map((p) => [p.id, [p.lon, p.speed]]),
		cusps: chart.cusps,
		aspects: chart.aspects,
		balance: chart.balance,
		patterns: chart.patterns || computePatterns(chart.planets),
	};
}

/** Синастрия: две карты и межкартные аспекты (ComputeSynastry). */
export function computeSynastry(swe, {
	jd1, jd2, lat1, lon1, hsys = 'P', planets = PLANET_IDS,
	aspectAngles = null, maxOrb = null, orbMap = null, houseOrbMap = null, patternOrbs = null, houses = true, housePoints = [],
}) {
	const a = computeNatal(swe, { jd: jd1, lat: lat1, lon: lon1, hsys, planets, houses, orbMap, houseOrbMap, aspectAngles, patternOrbs });
	const patternOverrides = patternConfigFromOrbs(patternOrbs);
	const planetCfgs = configsFor({ angles: aspectAngles, maxOrb, orbMap });
	const houseCfgs = houseOrbMap && typeof houseOrbMap === 'object'
		? configsFor({ angles: aspectAngles, maxOrb, orbMap: houseOrbMap })
		: planetCfgs;
	const b = swe.natal({ jd: jd2, lat: lat1, lon: lon1, hsys, planets });
	const armc = a.ascmc[2];
	const eps = swe.position(jd1, -1).lon; // SE_ECL_NUT: eps[0] лежит в lon

	const planetsB = b.planets.map((p) => ({
		id: p.id,
		lon: p.lon,
		speed: p.speed,
		house: swe.housePos({ armc, lat: lat1, eps, hsys, lon: p.lon, planetLat: p.lat }),
	}));

	const aspects = [];
	for (const pB of planetsB) {
		for (const pA of a.planets) {
			const asp = planetCfgs ? calculateAspectWith(pB.lon, pA.lon, planetCfgs) : calculateAspect(pB.lon, pA.lon);
			if (!asp) continue;
			if (!planetCfgs && aspectAngles && !aspectAngles.includes(asp.angle)) continue;
			if (!planetCfgs && maxOrb != null && asp.orb > maxOrb) continue;
			aspects.push({
				planet_1_id: pB.id,
				planet_2_id: pA.id,
				planet_1: planetName(pB.id) + ' (Transit)',
				planet_2: planetName(pA.id) + ' (Natal)',
				type: asp.name,
				degree: asp.orb,
				orb: asp.orb,
			});
		}
	}
	aspects.push(...buildHouseAspects(planetsB, a.cusps, housePoints, {
		angles: aspectAngles, maxOrb, orbMap: houseOrbMap || orbMap,
		suffix1: ' (Transit)', suffix2: ' (Natal)',
	}));
	aspects.sort((x, y) => (x.planet_1_id === y.planet_1_id
		? x.planet_2_id - y.planet_2_id
		: x.planet_1_id - y.planet_1_id));

	// Как в ComputeSynastry/ToSynastryData: у chart1 аспекты межкартные,
	// у chart2 — дома первой карты и никаких аспектов.
	const chart1 = {
		planets: a.planets.map((p) => [p.id, [p.lon, p.speed]]),
		cusps: a.cusps,
		aspects,
		balance: computeBalance(a.planets),
		patterns: a.patterns || computePatterns(a.planets, patternOverrides),
	};
	const chart2 = {
		planets: planetsB.map((p) => [p.id, [p.lon, p.speed]]),
		cusps: houses ? a.cusps : [],
		balance: computeBalance(planetsB),
		patterns: computePatterns(planetsB, patternOverrides),
	};
	return { chart1, chart2, aspects };
}

/**
 * Контекст периода: шаги, срезы, натальные долготы и конфиги аспектов.
 * Общий для последовательного расчёта и параллельного (воркеры + main).
 */
export function periodContext({
	natal, startJd, endJd, startMs, stepHours = 24,
	transitPlanets = DEFAULT_TRANSIT_PLANETS,
	maxOrb = null, aspectAngles = MAJOR_ASPECT_ANGLES, orbMap = null,
	timeZone = 'UTC', msFromJd: toMs = null, housePoints = [],
}) {
	const hasOrbMap = !!(orbMap && typeof orbMap === 'object');
	if (maxOrb == null) maxOrb = hasOrbMap ? 0 : 1;
	const orbCap = Number(maxOrb) > 0 ? Number(maxOrb) : 0;
	const cfgs = hasOrbMap
		? aspectConfigs(aspectAngles && aspectAngles.length ? aspectAngles : Object.keys(orbMap).map(Number), orbMap)
		: aspectConfigs(aspectAngles, maxOrb);
	if (orbCap > 0) cfgs.forEach((c) => { if (c.orb > orbCap) c.orb = orbCap; });
	const stepDays = stepHours / 24;
	const steps = Math.floor((endJd - startJd) / stepDays + 1e-9) + 1;
	if (steps < 1) throw new Error('natal-period: пустой период');
	const stepMs = stepHours * 3600 * 1000;
	const startMsVal = Number.isFinite(startMs) ? startMs : (toMs ? toMs(startJd) : 0);
	const points = (natal.planets || []).map((p) => (Array.isArray(p)
		? { id: Number(p[0]), lon: Number(p[1][0]) }
		: { id: p.id, lon: p.lon }));
	// Начала домов натала: псевдо-ID 101..112, долгота — куспид.
	const cusps = (natal && natal.cusps) || [];
	if (Array.isArray(cusps) && cusps.length === 12) {
		const seen = new Set();
		for (const raw of housePoints || []) {
			const h = Number(raw);
			if (!Number.isInteger(h) || h < 1 || h > 12 || seen.has(h)) continue;
			const lon = Number(cusps[h - 1]);
			if (!Number.isFinite(lon)) continue;
			seen.add(h);
			points.push({ id: housePointId(h), lon });
		}
	}
	return {
		startJd,
		stepDays,
		steps,
		stepMs,
		startMs: startMsVal,
		endMs: startMsVal + (steps - 1) * stepMs,
		halfWindowMs: stepMs,
		nT: transitPlanets.length,
		transitPlanets: Array.from(transitPlanets),
		natalIDs: points.map((p) => p.id),
		natalLons: points.map((p) => p.lon),
		cfgs,
		maxOrb,
		timeZone,
	};
}

/** Ряды транзитов (date + [lon, speed, house]) из готовых позиций. */
export function buildPeriodSeries({
	positions, startMs, stepMs, transitPlanets, timeZone = 'UTC', cusps = null,
}) {
	const steps = positions.steps;
	const nT = transitPlanets.length;
	const series = { date: [], planets: {} };
	const rows = transitPlanets.map((id) => {
		const key = String(id);
		series.planets[key] = [];
		return series.planets[key];
	});
	for (let slice = 0; slice < steps; slice++) {
		const sliceMs = startMs + slice * stepMs;
		series.date.push(formatRFC3339(sliceMs, timeZone));
		for (let i = 0; i < nT; i++) {
			const off = slice * nT + i;
			const lon = positions.lon[off];
			rows[i].push([lon, positions.speed[off], houseOfLongitude(lon, cusps)]);
		}
	}
	return series;
}

/**
 * Проход по срезам: входы/выходы аспектов и задания на уточнение exact.
 * Сам exact не считает — задания можно раздать воркерам.
 */
export function scanPeriod({ positions, ctx }) {
	const {
		steps, stepMs, startMs, startJd, stepDays, nT,
		transitPlanets, natalIDs, natalLons, cfgs, maxOrb, timeZone,
	} = ctx;
	// Плоский массив состояний: строковые ключи в Map на 1,3 млн итераций
	// съедают больше времени, чем сам расчёт. Индекс — (tid*32+ni)*256+angle.
	// 32 — запас на натальные точки: 12 планет + 12 куспидов (было 16).
	const NATAL_SLOT_STRIDE = 32;
	const stateSlots = [];
	const usedStates = [];
	const events = [];
	const tasks = [];
	for (let slice = 0; slice < steps; slice++) {
		const sliceMs = startMs + slice * stepMs;
		for (let ti = 0; ti < nT; ti++) {
			const tid = transitPlanets[ti];
			const lt = positions.lon[slice * nT + ti];
			for (let ni = 0; ni < natalIDs.length; ni++) {
				const nid = natalIDs[ni];
				const ln = natalLons[ni];
				const diff = getShortestDiff(lt, ln);
				for (const cfg of cfgs) {
					const d = Math.abs(diff - cfg.angle);
					const orb = cfg.orb;
					const key = (tid * NATAL_SLOT_STRIDE + ni) * 256 + cfg.angle;
					let st = stateSlots[key];
					if (!st) {
						st = { transitID: tid, natalID: nid, natalLon: ln, angle: cfg.angle, orb, inside: false, hasMin: false };
						stateSlots[key] = st;
						usedStates.push(st);
					}
					if (slice === 0) {
						st.prevMs = sliceMs;
						st.prevLonT = lt;
						st.prevD = d;
						st.inside = d <= orb;
						if (st.inside) {
							st.minD = d;
							st.minMs = sliceMs;
							st.minJd = startJd + slice * stepDays;
							st.minLonT = lt;
							st.hasMin = true;
						}
						continue;
					}
					const insidePrev = st.inside;
					const insideNow = d <= orb;
					if (insideNow && !insidePrev) {
						let f = 0;
						if (st.prevD !== d) f = (st.prevD - orb) / (st.prevD - d);
						const et = st.prevMs + f * (sliceMs - st.prevMs);
						events.push(makeEvent(et, tid, nid, cfg, orb, 'enter', timeZone));
					}
					if (insideNow) {
						if (!st.hasMin || d < st.minD) {
							st.minD = d;
							st.minMs = sliceMs;
							st.minJd = startJd + slice * stepDays;
							st.minLonT = lt;
							st.hasMin = true;
						}
					}
					if (!insideNow && insidePrev) {
						let f = 0;
						if (d !== st.prevD) f = (orb - st.prevD) / (d - st.prevD);
						const xt = st.prevMs + f * (sliceMs - st.prevMs);
						if (st.hasMin) {
							tasks.push({
								transit_id: tid, natal_id: nid, natal_lon: ln, angle: cfg.angle,
								min_jd: st.minJd, min_ms: st.minMs,
							});
						}
						events.push(makeEvent(xt, tid, nid, cfg, orb, 'leave', timeZone));
						st.inside = false;
						st.hasMin = false;
						st.minD = 0;
					}
					st.prevD = d;
					st.prevMs = sliceMs;
					st.prevLonT = lt;
					st.inside = insideNow;
				}
			}
		}
	}
	// Эпизоды, не закрывшиеся к концу периода.
	for (const st of usedStates) {
		if (st.inside && st.hasMin) {
			tasks.push({
				transit_id: st.transitID, natal_id: st.natalID, natal_lon: st.natalLon,
				angle: st.angle, min_jd: st.minJd, min_ms: st.minMs,
			});
		}
	}
	return { events, tasks };
}

/**
 * Пакетный Newton для exact: все задания идут одним positionsSeries на
 * итерацию, поэтому тысячи событий — это ~7 вызовов wasm, а не десятки тысяч.
 * Семантика повторяет findExact(refine='newton'), включая откат на золотое
 * сечение для вырожденных случаев.
 */
function resolveExactNewtonBatch(swe, tasks, { startMs, endMs, halfWindowMs, timeZone, onProgress }) {
	const n = tasks.length;
	const work = new Array(n);
	const jd = new Float64Array(n);
	const ids = new Int32Array(n);
	const activeIdx = new Int32Array(n);

	for (let i = 0; i < n; i++) {
		const task = tasks[i];
		work[i] = {
			task,
			approxMs: task.min_ms,
			approxJd: task.min_jd,
			lo: task.min_ms - halfWindowMs,
			hi: task.min_ms + halfWindowMs,
			t: task.min_ms,
			target: 0,
			startOrb: 0,
			active: true,
			fallback: false,
		};
		jd[i] = task.min_jd;
		ids[i] = task.transit_id;
	}

	let res = swe.positionsSeries(jd, ids);
	for (let i = 0; i < n; i++) {
		const w = work[i];
		const task = w.task;
		const signed = normalizeSigned(res.lon[i] - task.natal_lon);
		w.target = Math.abs(normalizeSigned(signed + task.angle)) < Math.abs(normalizeSigned(signed - task.angle))
			? -task.angle
			: task.angle;
		w.startOrb = Math.abs(getShortestDiff(res.lon[i], task.natal_lon) - task.angle);
	}

	for (let iter = 0; iter < 6; iter++) {
		let m = 0;
		for (let i = 0; i < n; i++) {
			const w = work[i];
			if (!w.active) continue;
			jd[m] = w.approxJd + (w.t - w.approxMs) / 86400000;
			ids[m] = w.task.transit_id;
			activeIdx[m] = i;
			m++;
		}
		if (!m) break;
		res = swe.positionsSeries(jd.subarray(0, m), ids.subarray(0, m));
		for (let k = 0; k < m; k++) {
			const w = work[activeIdx[k]];
			const task = w.task;
			const f = normalizeSigned(res.lon[k] - task.natal_lon) - w.target;
			const df = res.speed[k] / 86400000;
			if (!Number.isFinite(df) || Math.abs(df) < 1e-12) {
				w.active = false;
				continue;
			}
			const next = w.t - f / df;
			if (!Number.isFinite(next) || next < w.lo || next > w.hi) {
				w.active = false;
				continue;
			}
			w.t = next;
			if (Math.abs(f) < 1e-7) w.active = false;
		}
	}

	// Финальные орбы — одной пачкой; откат на золотое сечение только там,
	// где Ньютон ушёл на соседнюю ветку (редкие станции/границы).
	for (let i = 0; i < n; i++) {
		jd[i] = work[i].approxJd + (work[i].t - work[i].approxMs) / 86400000;
		ids[i] = work[i].task.transit_id;
	}
	res = swe.positionsSeries(jd, ids);
	const events = [];
	let fallbacks = 0;
	for (let i = 0; i < n; i++) {
		const w = work[i];
		const task = w.task;
		const orb = Math.abs(getShortestDiff(res.lon[i], task.natal_lon) - task.angle);
		if (!Number.isFinite(orb) || orb > w.startOrb) {
			w.fallback = true;
			fallbacks++;
			continue;
		}
		const ms = Math.round(w.t);
		if (ms >= startMs && ms <= endMs) {
			const cfg = { name: aspectName(task.angle), angle: task.angle };
			events.push(makeEvent(ms, task.transit_id, task.natal_id, cfg, orb, 'exact', timeZone));
		}
		if (onProgress && ((i + 1) % 32 === 0 || i + 1 === n)) {
			onProgress({ done: i + 1, total: n });
		}
	}
	for (let i = 0; i < n; i++) {
		const w = work[i];
		if (!w.fallback) continue;
		const task = w.task;
		const exact = findExact(swe, task.transit_id, task.natal_lon, task.angle, w.approxJd, w.approxMs, halfWindowMs, 'newton');
		if (exact.ms >= startMs && exact.ms <= endMs) {
			const cfg = { name: aspectName(task.angle), angle: task.angle };
			events.push(makeEvent(exact.ms, task.transit_id, task.natal_id, cfg, exact.orb, 'exact', timeZone));
		}
	}
	return { events, calls: n, fallbacks };
}

/** Уточнение exact по заданиям scanPeriod. */
export function resolveExactTasks(swe, tasks, {
	startMs, endMs, halfWindowMs = 0, refine = 'golden', timeZone = 'UTC', onProgress = null, batch = true,
}) {
	if (refine === 'newton' && batch && tasks.length > 1 && typeof swe.positionsSeries === 'function') {
		return resolveExactNewtonBatch(swe, tasks, { startMs, endMs, halfWindowMs, timeZone, onProgress });
	}
	const events = [];
	let calls = 0;
	for (let i = 0; i < tasks.length; i++) {
		const task = tasks[i];
		const exact = findExact(swe, task.transit_id, task.natal_lon, task.angle, task.min_jd, task.min_ms, halfWindowMs, refine);
		calls++;
		if (exact.ms >= startMs && exact.ms <= endMs) {
			const cfg = { name: aspectName(task.angle), angle: task.angle };
			events.push(makeEvent(exact.ms, task.transit_id, task.natal_id, cfg, exact.orb, 'exact', timeZone));
		}
		if (onProgress && ((i + 1) % 32 === 0 || i + 1 === tasks.length)) {
			onProgress({ done: i + 1, total: tasks.length });
		}
	}
	return { events, calls, fallbacks: 0 };
}

/** Стабильный порядок событий по дате (данные воркеров приходят не по порядку). */
export function sortPeriodEvents(events) {
	return events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * Позиции + ряды транзитов для одного куска периода (задача воркера).
 * Exact здесь не считается: задания собирает scanPeriod по всему периоду,
 * поэтому границы кусков не влияют на события.
 */
export async function computePeriodChunk(swe, {
	natal: natalInput, startJd, endJd, startMs, stepHours = 24,
	transitPlanets = DEFAULT_TRANSIT_PLANETS, timeZone = 'UTC', houses = true,
	patternOrbs = null, chunkSteps = 256, onProgress = null, signal = null, housePoints = [],
}) {
	const natal = computeNatal(swe, { ...natalInput, houses, patternOrbs });
	const ctx = periodContext({
		natal, startJd, endJd, startMs, stepHours, transitPlanets,
		msFromJd: (jd) => msFromJd(swe, jd), housePoints,
	});
	const positions = await swe.period({
		startJd, stepDays: ctx.stepDays, steps: ctx.steps, planets: transitPlanets,
		chunkSteps, onProgress, signal,
	});
	const series = buildPeriodSeries({
		positions, startMs: ctx.startMs, stepMs: ctx.stepMs,
		transitPlanets, timeZone, cusps: natal.cusps,
	});
	return {
		natal: toNatalData(natal),
		series,
		lon: positions.lon,
		speed: positions.speed,
		steps: positions.steps,
		startMs: ctx.startMs,
		stepMs: ctx.stepMs,
		endMs: ctx.endMs,
	};
}

/**
 * Натальная карта + транзиты за период (ComputeNatalPeriod).
 *
 * @param {object} swe — обёртка createSweph
 * @param {object} p
 * @param {{jd:number, lat:number, lon:number, hsys?:string}} p.natal
 * @param {number} p.startJd
 * @param {number} p.endJd
 * @param {number} [p.stepHours=24]
 * @param {number[]} [p.transitPlanets]
 * @param {number} [p.maxOrb=1]
 * @param {number[]} [p.aspectAngles]
 * @param {string} [p.timeZone='UTC']
 * @param {number} [p.chunkSteps] — размер пачки positions (прогресс/отмена)
 * @param {(p:{done:number,total:number})=>void} [p.onProgress]
 * @param {AbortSignal} [p.signal]
 * @returns {{natal:object, transits:{date:string[],planets:Object}, aspects:object[]}}
 */
export async function computeNatalPeriod(swe, {
	natal: natalInput,
	startJd, endJd, startMs, stepHours = 24,
	transitPlanets = DEFAULT_TRANSIT_PLANETS,
	maxOrb = null,
	aspectAngles = MAJOR_ASPECT_ANGLES,
	orbMap = null,
	patternOrbs = null,
	timeZone = 'UTC',
	refine = 'golden',
	houses = true,
	housePoints = [],
	chunkSteps = null,
	batchExact = true,
	onProgress = null,
	signal = null,
}) {
	const prof = { natal: 0, positions: 0, loop: 0, exact: 0, exactCalls: 0 };
	const tNatal = performance.now();
	const natal = computeNatal(swe, { ...natalInput, houses, patternOrbs });
	prof.natal = performance.now() - tNatal;

	const ctx = periodContext({
		natal, startJd, endJd, startMs, stepHours, transitPlanets,
		maxOrb, aspectAngles, orbMap, timeZone, msFromJd: (jd) => msFromJd(swe, jd), housePoints,
	});

	const tPos = performance.now();
	const positions = await swe.period({
		startJd, stepDays: ctx.stepDays, steps: ctx.steps, planets: transitPlanets,
		chunkSteps: chunkSteps ?? ctx.steps,
		onProgress: onProgress ? (p) => onProgress({ phase: 'positions', ...p }) : null,
		signal,
	});
	prof.positions = performance.now() - tPos;

	const tLoop = performance.now();
	const series = buildPeriodSeries({
		positions, startMs: ctx.startMs, stepMs: ctx.stepMs,
		transitPlanets, timeZone, cusps: natal.cusps,
	});
	const scan = scanPeriod({ positions, ctx });
	prof.loop = performance.now() - tLoop;

	const tExact = performance.now();
	const exact = resolveExactTasks(swe, scan.tasks, {
		startMs: ctx.startMs, endMs: ctx.endMs,
		halfWindowMs: ctx.halfWindowMs, refine, timeZone, batch: batchExact,
		onProgress: onProgress ? (p) => onProgress({ phase: 'exact', ...p }) : null,
	});
	prof.exact = performance.now() - tExact;
	prof.exactCalls = exact.calls;
	prof.exactFallbacks = exact.fallbacks || 0;
	prof.refine = refine;

	return {
		natal: toNatalData(natal),
		transits: series,
		aspects: sortPeriodEvents(scan.events.concat(exact.events)),
		profile: prof,
	};
}

// Точный момент аспекта. Сервер ищет минимум |орб| золотым сечением (20 вызовов
// swe_calc_ut на событие); здесь — метод Ньютона по знаковой разности долгот:
// обычно 4–5 вызовов и та же точность до секунды. Если скорость у нуля
// (станция) или шаг выходит за окно, откатываемся на золотое сечение.
function findExact(swe, transitID, natalLon, angle, approxJd, approxMs, halfWindowMs, refine = 'golden') {
	const lo = approxMs - halfWindowMs;
	const hi = approxMs + halfWindowMs;
	const posAt = (ms) => swe.position(approxJd + (ms - approxMs) / 86400000, transitID);
	const orbAt = (ms) => Math.abs(getShortestDiff(posAt(ms).lon, natalLon) - angle);
	if (!(hi > lo)) return { ms: approxMs, orb: orbAt(approxMs) };
	if (refine !== 'newton') {
		// Как сервер: dateToJulian в Go отбрасывает доли секунды, поэтому
		// золотое сечение идёт по секундной сетке — иначе даты разъезжаются
		// на несколько секунд с /api/v1/natal-period.
		const orbSec = (ms) => Math.abs(getShortestDiff(
			swe.position(jdFromMs(swe, ms), transitID).lon, natalLon,
		) - angle);
		const ms = goldenSectionSearch(lo, hi, orbSec);
		return { ms, orb: orbSec(ms) };
	}

	const start = posAt(approxMs);
	const signed = normalizeSigned(start.lon - natalLon);
	const target = Math.abs(normalizeSigned(signed + angle)) < Math.abs(normalizeSigned(signed - angle))
		? -angle
		: angle;

	let t = approxMs;
	for (let i = 0; i < 6; i++) {
		const p = posAt(t);
		const f = normalizeSigned(p.lon - natalLon) - target;
		const df = p.speed / 86400000;
		if (!Number.isFinite(df) || Math.abs(df) < 1e-12) break;
		const next = t - f / df;
		if (!Number.isFinite(next) || next < lo || next > hi) break;
		t = next;
		if (Math.abs(f) < 1e-7) break;
	}

	// Проверка: Ньютон мог уйти на соседнюю ветку аспекта.
	const orb = orbAt(t);
	if (!Number.isFinite(orb) || orb > orbAt(approxMs)) {
		const ms = goldenSectionSearch(lo, hi, orbAt);
		return { ms, orb: orbAt(ms) };
	}
	return { ms: Math.round(t), orb };
}

function normalizeSigned(a) {
	const r = ((a + 180) % 360 + 360) % 360 - 180;
	return r;
}

function makeEvent(ms, transitID, natalID, cfg, orb, kind, timeZone) {
	const ev = {
		date: formatRFC3339(ms, timeZone),
		transit_id: transitID,
		natal_id: natalID,
		type: cfg.name,
		angle: cfg.angle,
		orb,
		kind,
	};
	const house = Number(natalID) - HOUSE_POINT_BASE;
	if (house >= 1 && house <= 12) ev.natal_house = house;
	return ev;
}

/** Обратное преобразование JD → unix-ms (для форматирования срезов). */
export function msFromJd(swe, jd) {
	// JD 2440587.5 = 1970-01-01T00:00:00Z; сутки = 86400000 мс.
	return Math.round((jd - 2440587.5) * 86400000);
}
