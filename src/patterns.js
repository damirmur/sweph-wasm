/**
 * patterns.js — фигуры Джонса и аспектные конфигурации (порт pkg/astro/patterns.go).
 *
 * Классический скрипт: в браузере на страницах задаёт window.AstroPatterns,
 * в ESM-сборке (src/astro.js) импортируется ради побочного эффекта.
 * Правила и пороги совпадают с Go (PatternsSchema = 1): эталонные карты и
 * паритет проверяются тестом.
 *
 * Вход: планеты 0–9 в виде {id, lon} или [id, [lon, speed]] (как в ответе API);
 * узлы, Лилит и углы игнорируются. Выход: тот же JSON, что у сервера.
 */
(function (root, factory) {
	const api = factory();
	if (typeof module === 'object' && module.exports) module.exports = api;
	root.AstroPatterns = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
	'use strict';

	const SCHEMA = 1;

	const JONES_ORDER = ['splash', 'splay', 'bundle', 'bowl', 'locomotive', 'bucket', 'seesaw'];
	const CONFIG_ORDER = ['grand_cross', 'kite', 'grand_trine', 'yod', 't_square', 'stellium'];
	const CONFIG_RANK = {};
	CONFIG_ORDER.forEach((t, i) => { CONFIG_RANK[t] = i; });

	const PLANET_NAMES = {
		0: 'Sun', 1: 'Moon', 2: 'Mercury', 3: 'Venus', 4: 'Mars',
		5: 'Jupiter', 6: 'Saturn', 7: 'Uranus', 8: 'Neptune', 9: 'Pluto',
	};
	const SIGN_NAMES = [
		'Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo',
		'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces',
	];

	/** Пороги по умолчанию — DefaultPatternConfig из patterns.go. */
	function defaultConfig() {
		return {
			bundleSpan: 120,
			bowlSpan: 180,
			locomotiveSpan: 240,
			splashGap: 60,
			handleMinGap: 50,
			handleMinSum: 150,
			handleBaseSpan: 240,
			seesawSpan: 120,
			seesawSkew: 30,
			ambiguousShift: 10,
			stelliumMin: 3,
			aspectOrbs: [
				{ name: 'Conjunction', angle: 0, orb: 6 },
				{ name: 'Sextile', angle: 60, orb: 4 },
				{ name: 'Square', angle: 90, orb: 5 },
				{ name: 'Trine', angle: 120, orb: 6 },
				{ name: 'Quincunx', angle: 150, orb: 3 },
				{ name: 'Opposition', angle: 180, orb: 4 },
			],
			maxConfigurations: 12,
		};
	}

	function mergeConfig(overrides) {
		const cfg = defaultConfig();
		if (!overrides || typeof overrides !== 'object') return cfg;
		Object.keys(cfg).forEach((k) => {
			if (k === 'aspectOrbs') {
				if (Array.isArray(overrides.aspectOrbs)) cfg.aspectOrbs = overrides.aspectOrbs.map((a) => ({ ...a }));
				return;
			}
			if (overrides[k] !== undefined) cfg[k] = overrides[k];
		});
		return cfg;
	}

	function mod360(v) {
		const r = v % 360;
		return r < 0 ? r + 360 : r;
	}

	function roundTo(v, decimals) {
		const p = Math.pow(10, decimals);
		const r = Math.round(v * p) / p;
		return r === 0 ? 0 : r;
	}

	function planetName(id) {
		return PLANET_NAMES[id] || String(id);
	}

	function signName(sign) {
		return SIGN_NAMES[sign] || String(sign);
	}

	/**
	 * Оставляет только тела 0–9 (Солнце…Плутон), нормализует долготы, убирает
	 * дубли id (первое вхождение), сортирует по id — как patternBodies в Go.
	 */
	function patternBodies(planets) {
		const seen = new Set();
		const out = [];
		(planets || []).forEach((pl) => {
			let id;
			let lon;
			if (Array.isArray(pl)) {
				id = Number(pl[0]);
				const val = pl[1];
				lon = Number(Array.isArray(val) ? val[0] : val);
			} else if (pl && typeof pl === 'object') {
				id = Number(pl.id);
				lon = Number(pl.lon !== undefined ? pl.lon : pl.longitude);
			} else {
				return;
			}
			if (!Number.isInteger(id) || id < 0 || id > 9 || seen.has(id)) return;
			if (!Number.isFinite(lon)) return;
			seen.add(id);
			out.push({ id: id, lon: mod360(lon) });
		});
		out.sort((a, b) => a.id - b.id);
		return out;
	}

	// --- Фигуры Джонса ---

	function jonesGaps(bodies) {
		const n = bodies.length;
		const gaps = new Array(n);
		for (let i = 0; i < n; i++) {
			let next = bodies[(i + 1) % n].lon;
			if (i === n - 1) next += 360;
			gaps[i] = next - bodies[i].lon;
		}
		return gaps;
	}

	function jonesMaxGap(bodies) {
		const gaps = jonesGaps(bodies);
		let maxGap = 0;
		for (const g of gaps) if (g > maxGap) maxGap = g;
		return maxGap;
	}

	/** Дуга и середина группы тел from..to включительно по кругу вперёд. */
	function groupArc(bodies, from, to) {
		const n = bodies.length;
		const first = bodies[from].lon;
		let prev = first;
		let last = first;
		let count = 1;
		let i = from;
		while (i !== to) {
			i = (i + 1) % n;
			let lon = bodies[i].lon;
			while (lon < prev) lon += 360;
			prev = lon;
			last = lon;
			count++;
		}
		return {
			span: last - first,
			center: mod360((first + last) / 2),
			count: count,
		};
	}

	function findBucketHandle(sorted, gaps, cfg) {
		const n = sorted.length;
		if (n < 4) return { idx: -1, base: 0 };
		let bestIdx = -1;
		let bestSum = -1;
		let bestBase = 0;
		for (let i = 0; i < n; i++) {
			const prevGap = gaps[(i - 1 + n) % n];
			const nextGap = gaps[i];
			if (prevGap < cfg.handleMinGap || nextGap < cfg.handleMinGap) continue;
			const sum = prevGap + nextGap;
			if (sum < cfg.handleMinSum) continue;
			const base = sorted.slice(0, i).concat(sorted.slice(i + 1));
			const baseSpan = 360 - jonesMaxGap(base);
			if (baseSpan > cfg.handleBaseSpan) continue;
			if (sum > bestSum || (sum === bestSum && (bestIdx < 0 || sorted[i].id < sorted[bestIdx].id))) {
				bestIdx = i;
				bestSum = sum;
				bestBase = baseSpan;
			}
		}
		return { idx: bestIdx, base: bestBase };
	}

	function classifyJones(bodies, cfg) {
		const n = bodies.length;
		const sorted = bodies.slice().sort((a, b) => (a.lon !== b.lon ? a.lon - b.lon : a.id - b.id));
		const gaps = jonesGaps(sorted);
		let maxGap = 0;
		for (const g of gaps) if (g > maxGap) maxGap = g;
		const span = 360 - maxGap;

		const bucket = findBucketHandle(sorted, gaps, cfg);
		if (bucket.idx >= 0) {
			const prevGap = gaps[(bucket.idx - 1 + n) % n];
			const nextGap = gaps[bucket.idx];
			let g1 = prevGap;
			let g2 = nextGap;
			if (g2 > g1) [g1, g2] = [g2, g1];
			const baseType = bucket.base <= cfg.bowlSpan ? 'bowl' : 'locomotive';
			return {
				typ: 'bucket',
				base: baseType,
				handle: sorted[bucket.idx].id,
				span: bucket.base,
				gap: g1,
				gaps: [g1, g2],
			};
		}

		const bigGaps = [];
		for (let i = 0; i < n; i++) if (gaps[i] >= cfg.splashGap) bigGaps.push(i);
		if (bigGaps.length === 0) {
			return { typ: 'splash', handle: -1, span: span, gap: maxGap };
		}
		if (bigGaps.length === 1) {
			let typ = 'splay';
			if (span <= cfg.bundleSpan) typ = 'bundle';
			else if (span <= cfg.bowlSpan) typ = 'bowl';
			else if (span <= cfg.locomotiveSpan) typ = 'locomotive';
			return { typ: typ, handle: -1, span: span, gap: maxGap };
		}
		if (bigGaps.length === 2) {
			let i1 = bigGaps[0];
			let i2 = bigGaps[1];
			if (i1 > i2) [i1, i2] = [i2, i1];
			const a = groupArc(sorted, (i1 + 1) % n, i2);
			const b = groupArc(sorted, (i2 + 1) % n, i1);
			if (a.count > 0 && b.count > 0 && a.span <= cfg.seesawSpan && b.span <= cfg.seesawSpan) {
				let d = Math.abs(a.center - b.center);
				if (d > 180) d = 360 - d;
				if (Math.abs(d - 180) <= cfg.seesawSkew) {
					return { typ: 'seesaw', handle: -1, span: span, gap: maxGap };
				}
			}
		}
		return { typ: 'splay', handle: -1, span: span, gap: maxGap };
	}

	function detectJones(bodies, cfg) {
		const primary = classifyJones(bodies, cfg);
		const fig = {
			type: primary.typ,
			span: roundTo(primary.span, 1),
			gap: roundTo(primary.gap, 1),
		};
		if (primary.base) fig.base = primary.base;
		if (primary.handle >= 0) fig.handle = planetName(primary.handle);
		if (primary.gaps) fig.gaps = [roundTo(primary.gaps[0], 1), roundTo(primary.gaps[1], 1)];
		fig.ambiguous = [];

		const shift = cfg.ambiguousShift;
		if (!(shift > 0)) {
			return reorderJones(fig);
		}
		const found = new Set();
		const fields = [
			'bundleSpan', 'bowlSpan', 'locomotiveSpan', 'splashGap', 'handleMinGap',
			'handleMinSum', 'handleBaseSpan', 'seesawSpan', 'seesawSkew',
		];
		for (const field of fields) {
			for (const delta of [shift, -shift]) {
				const c = { ...cfg, [field]: cfg[field] + delta };
				const alt = classifyJones(bodies, c);
				if (alt.typ && alt.typ !== fig.type) found.add(alt.typ);
			}
		}
		for (const t of JONES_ORDER) if (found.has(t)) fig.ambiguous.push(t);
		return reorderJones(fig);
	}

	/** Порядок ключей как в Go-структуре JonesFigure. */
	function reorderJones(fig) {
		const out = { type: fig.type };
		if (fig.base) out.base = fig.base;
		if (fig.handle) out.handle = fig.handle;
		out.span = fig.span;
		out.gap = fig.gap;
		if (fig.gaps) out.gaps = fig.gaps;
		out.ambiguous = fig.ambiguous;
		return out;
	}

	// --- Аспектные конфигурации ---

	function matchPatternAspect(lon1, lon2, cfgs) {
		let diff = Math.abs(lon1 - lon2) % 360;
		if (diff > 180) diff = 360 - diff;
		for (const a of cfgs) {
			const exact = Math.abs(diff - a.angle);
			if (exact <= a.orb) {
				const strength = a.orb > 0 ? 1 - exact / a.orb : 1;
				return { name: a.name, strength: strength };
			}
		}
		return null;
	}

	function edgeKey(a, b) {
		return a < b ? a + ':' + b : b + ':' + a;
	}

	function edgeBetween(edges, a, b) {
		return edges[edgeKey(a, b)] || null;
	}

	function minStrength(vals) {
		let m = 1;
		for (let i = 0; i < vals.length; i++) {
			if (i === 0 || vals[i] < m) m = vals[i];
		}
		return m;
	}

	function sortedIDs(...ids) {
		return ids.slice().sort((a, b) => a - b);
	}

	function idNames(ids) {
		return ids.map(planetName);
	}

	function detectConfigurations(bodies, cfg) {
		const seen = new Set();
		const items = [];
		const add = (c) => {
			const key = c.type + '|' + c.planets.join(',') + '|' + (c.apex || '') + '|' + (c.sign || '');
			if (seen.has(key)) return;
			seen.add(key);
			c.strength = roundTo(c.strength, 2);
			items.push({ cfg: c, score: c.strength, key: key });
		};

		const n = bodies.length;
		const ids = bodies.map((b) => b.id);

		// Стеллиум: >= StelliumMin планет в одном знаке.
		const bySign = new Map();
		for (const b of bodies) {
			const sign = ((Math.floor(b.lon / 30) % 12) + 12) % 12;
			if (!bySign.has(sign)) bySign.set(sign, []);
			bySign.get(sign).push(b);
		}
		for (let sign = 0; sign < 12; sign++) {
			const group = bySign.get(sign);
			if (!group || group.length < cfg.stelliumMin) continue;
			let lo = group[0].lon;
			let hi = group[0].lon;
			for (const b of group) {
				if (b.lon < lo) lo = b.lon;
				if (b.lon > hi) hi = b.lon;
			}
			let strength = 1 - (hi - lo) / 30;
			if (strength < 0) strength = 0;
			const groupIDs = group.map((b) => b.id).sort((a, b) => a - b);
			add({ type: 'stellium', planets: idNames(groupIDs), sign: signName(sign), strength: strength });
		}

		const edges = {};
		for (let i = 0; i < n; i++) {
			for (let j = i + 1; j < n; j++) {
				const a = bodies[i];
				const b = bodies[j];
				const e = matchPatternAspect(a.lon, b.lon, cfg.aspectOrbs);
				if (e) edges[edgeKey(a.id, b.id)] = e;
			}
		}

		// Тау-квадрат: оппозиция A–B и планета C в квадрате к обеим.
		for (let i = 0; i < n; i++) {
			for (let j = i + 1; j < n; j++) {
				const a = ids[i];
				const b = ids[j];
				const opp = edgeBetween(edges, a, b);
				if (!opp || opp.name !== 'Opposition') continue;
				for (const c of ids) {
					if (c === a || c === b) continue;
					const s1 = edgeBetween(edges, a, c);
					const s2 = edgeBetween(edges, b, c);
					if (!s1 || !s2 || s1.name !== 'Square' || s2.name !== 'Square') continue;
					const set = sortedIDs(a, b, c);
					add({
						type: 't_square',
						planets: idNames(set),
						apex: planetName(c),
						strength: minStrength([opp.strength, s1.strength, s2.strength]),
					});
				}
			}
		}

		// Большие трины (нужны и для кайтов).
		const trines = [];
		for (let i = 0; i < n; i++) {
			for (let j = i + 1; j < n; j++) {
				const e1 = edgeBetween(edges, ids[i], ids[j]);
				if (!e1 || e1.name !== 'Trine') continue;
				for (let k = j + 1; k < n; k++) {
					const e2 = edgeBetween(edges, ids[i], ids[k]);
					const e3 = edgeBetween(edges, ids[j], ids[k]);
					if (!e2 || !e3 || e2.name !== 'Trine' || e3.name !== 'Trine') continue;
					trines.push([ids[i], ids[j], ids[k]]);
					const set = sortedIDs(ids[i], ids[j], ids[k]);
					add({
						type: 'grand_trine',
						planets: idNames(set),
						strength: minStrength([e1.strength, e2.strength, e3.strength]),
					});
				}
			}
		}

		// Большой крест: 4 планеты, две оппозиции + четыре квадрата.
		for (let i = 0; i < n; i++) {
			for (let j = i + 1; j < n; j++) {
				for (let k = j + 1; k < n; k++) {
					for (let l = k + 1; l < n; l++) {
						const quad = [ids[i], ids[j], ids[k], ids[l]];
						const pairings = [
							[[0, 1], [2, 3]],
							[[0, 2], [1, 3]],
							[[0, 3], [1, 2]],
						];
						let matched = false;
						let strength = 1;
						for (const p of pairings) {
							const e1 = edgeBetween(edges, quad[p[0][0]], quad[p[0][1]]);
							const e2 = edgeBetween(edges, quad[p[1][0]], quad[p[1][1]]);
							if (!e1 || !e2 || e1.name !== 'Opposition' || e2.name !== 'Opposition') continue;
							const cross = [
								[quad[p[0][0]], quad[p[1][0]]],
								[quad[p[0][0]], quad[p[1][1]]],
								[quad[p[0][1]], quad[p[1][0]]],
								[quad[p[0][1]], quad[p[1][1]]],
							];
							let allSq = true;
							let st = minStrength([e1.strength, e2.strength]);
							for (const cp of cross) {
								const es = edgeBetween(edges, cp[0], cp[1]);
								if (!es || es.name !== 'Square') { allSq = false; break; }
								st = Math.min(st, es.strength);
							}
							if (allSq) { matched = true; strength = st; break; }
						}
						if (!matched) continue;
						const set = sortedIDs(quad[0], quad[1], quad[2], quad[3]);
						add({ type: 'grand_cross', planets: idNames(set), strength: strength });
					}
				}
			}
		}

		// Кайт: большой трин + планета напротив одного из трёх и в секстиле к двум.
		for (const tr of trines) {
			for (const d of ids) {
				if (d === tr[0] || d === tr[1] || d === tr[2]) continue;
				for (let idx = 0; idx < 3; idx++) {
					const x = tr[idx];
					const y = tr[(idx + 1) % 3];
					const z = tr[(idx + 2) % 3];
					const eOpp = edgeBetween(edges, d, x);
					const eS1 = edgeBetween(edges, d, y);
					const eS2 = edgeBetween(edges, d, z);
					if (!eOpp || eOpp.name !== 'Opposition' || !eS1 || eS1.name !== 'Sextile' || !eS2 || eS2.name !== 'Sextile') continue;
					const eT1 = edgeBetween(edges, tr[0], tr[1]);
					const eT2 = edgeBetween(edges, tr[0], tr[2]);
					const eT3 = edgeBetween(edges, tr[1], tr[2]);
					const set = sortedIDs(tr[0], tr[1], tr[2], d);
					add({
						type: 'kite',
						planets: idNames(set),
						apex: planetName(d),
						strength: minStrength([eOpp.strength, eS1.strength, eS2.strength, eT1.strength, eT2.strength, eT3.strength]),
					});
					break;
				}
			}
		}

		// Йод: две планеты в секстиле, обе в квинконсе (150°) к вершине.
		for (let i = 0; i < n; i++) {
			for (let j = i + 1; j < n; j++) {
				for (let k = j + 1; k < n; k++) {
					const tri = [ids[i], ids[j], ids[k]];
					for (let apexIdx = 0; apexIdx < 3; apexIdx++) {
						const apex = tri[apexIdx];
						const a = tri[(apexIdx + 1) % 3];
						const b = tri[(apexIdx + 2) % 3];
						const e1 = edgeBetween(edges, apex, a);
						const e2 = edgeBetween(edges, apex, b);
						const e3 = edgeBetween(edges, a, b);
						if (!e1 || !e2 || !e3 || e1.name !== 'Quincunx' || e2.name !== 'Quincunx' || e3.name !== 'Sextile') continue;
						const set = sortedIDs(tri[0], tri[1], tri[2]);
						add({
							type: 'yod',
							planets: idNames(set),
							apex: planetName(apex),
							strength: minStrength([e1.strength, e2.strength, e3.strength]),
						});
						break;
					}
				}
			}
		}

		items.sort((a, b) => {
			if (a.score !== b.score) return b.score - a.score;
			const ra = CONFIG_RANK[a.cfg.type];
			const rb = CONFIG_RANK[b.cfg.type];
			if (ra !== rb) return ra - rb;
			const ka = a.cfg.planets.join(',') + '|' + (a.cfg.apex || '') + '|' + (a.cfg.sign || '');
			const kb = b.cfg.planets.join(',') + '|' + (b.cfg.apex || '') + '|' + (b.cfg.sign || '');
			return ka < kb ? -1 : (ka > kb ? 1 : 0);
		});

		return items.map((it) => {
			const c = it.cfg;
			const out = { type: c.type, planets: c.planets };
			if (c.apex) out.apex = c.apex;
			if (c.sign) out.sign = c.sign;
			out.strength = c.strength;
			return out;
		});
	}

	/**
	 * computePatterns(planets, overrides) — фигура Джонса и конфигурации аспектов.
	 * Результат совпадает с Go DetectPatterns (schema=1).
	 */
	function computePatterns(planets, overrides) {
		const cfg = mergeConfig(overrides);
		const bodies = patternBodies(planets);
		const set = {
			schema: SCHEMA,
			jones: { type: '', span: 0, gap: 0, ambiguous: [] },
			configurations: [],
		};
		if (bodies.length < 3) return set;
		set.jones = detectJones(bodies, cfg);
		set.configurations = detectConfigurations(bodies, cfg);
		if (cfg.maxConfigurations > 0 && set.configurations.length > cfg.maxConfigurations) {
			set.configurations = set.configurations.slice(0, cfg.maxConfigurations);
			set.truncated = true;
		}
		return set;
	}

	return {
		SCHEMA: SCHEMA,
		computePatterns: computePatterns,
		defaultConfig: defaultConfig,
	};
});
