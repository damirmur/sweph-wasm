// Проверка клиентского слоя (src/astro.js): orbMap, maxOrb-потолок и минорные
// аспекты без wasm (позиции подставляет заглушка swe.natal).
import { aspectConfigs, computeNatal, periodContext } from '../src/astro.js';

function natalStub() {
  return {
    planets: [
      { id: 0, lon: 10, speed: 1, lat: 0, house: 1 },
      { id: 1, lon: 57, speed: 13, lat: 0, house: 2 }, // 47° — полуквадрат 45°
    ],
    cusps: Array.from({ length: 13 }, (_, i) => i * 30),
    ascmc: [0, 0, 0, 0, 0, 0, 0, 0],
  };
}
const swe = { natal: natalStub };
function check(c, m) { if (!c) { console.error('FAIL:', m); process.exit(1); } }

const cfgs = aspectConfigs([0, 45, 60, 90, 120, 180], { 0: 6, 45: 2.5, 60: 4, 90: 5, 120: 6, 180: 4 });
check(cfgs.find((c) => c.angle === 45 && c.orb === 2.5), 'aspectConfigs с orbMap');
const chart = computeNatal(swe, {
  jd: 2451545, lat: 0, lon: 0,
  aspectAngles: [0, 45, 60, 90, 120, 180],
  orbMap: { 0: 6, 45: 2, 60: 4, 90: 5, 120: 6, 180: 4 },
  patternOrbs: { 0: 6, 60: 4, 90: 5, 120: 6, 150: 3, 180: 4 },
});
check(chart.aspects.some((a) => a.type === 'Semisquare' && Math.abs(a.orb - 2) < 1e-6), 'полуквадрат с orbMap');
check(chart.patterns && chart.patterns.schema === 1, 'patterns с patternOrbs');
const abs = computeNatal(swe, { jd: 2451545, lat: 0, lon: 0, aspectAngles: [60], orbMap: { 45: 2, 60: 4 } });
check(!abs.aspects.some((a) => a.type === 'Semisquare'), 'без 60/45 в aspectAngles нет полуквадрата');

const ctx = periodContext({
  natal: chart, startJd: 2451545, endJd: 2451546, startMs: 0, stepHours: 24,
  transitPlanets: [0], maxOrb: 1.5, aspectAngles: [0, 45],
  orbMap: { 0: 4, 45: 3 },
});
check(ctx.cfgs.find((c) => c.angle === 0).orb === 1.5, 'maxOrb ограничивает орбис сверху');
check(ctx.cfgs.find((c) => c.angle === 45).orb === 1.5, 'maxOrb ограничивает минорный орбис');
console.log('parity-orbs: OK');
