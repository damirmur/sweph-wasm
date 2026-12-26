# sweph-wasm

Swiss Ephemeris в WebAssembly для [astro3d.ru](https://astro3d.ru): bulk-расчёты
позиций планет за период без JSON на каждый шаг. C-цикл пишет в типизированные
массивы, JS выделяет память и копирует результат; расчёт идёт в Web Worker с
прогрессом и отменой.

Репозиторий — spike/движок, а не готовый клиент: логика карт, аспектов и событий
остаётся в `astro-core` / будущем клиентском слое.

## Сборка

Нужны `emcc` (emsdk), `gcc`, `node` 18+.

```bash
./scripts/build-wasm.sh      # dist/sweph.mjs + dist/sweph.wasm (без эфемерид)
./scripts/build-native.sh    # dist/native/astro-bench — эталон для паритета
./scripts/prepare-ephe.sh    # ephe/{sepl,semo}_18.se1 для тестов/замеров
```

`prepare-ephe.sh` берёт `sepl_18.se1` и `semo_18.se1` из локального каталога
`/home/dmyr/app/data/ephe`, иначе качает с `astro.com`. `seas_18.se1`
(астероиды) не нужен: клиентский набор — планеты и Луна (id `0..10,12`). В git
эфемериды не хранятся; в статике сайта они лежат рядом с wasm и пишутся в MEMFS
через `swe.installEphemeris(files)` (см. `src/sweph.js`).

## Использование

```js
import { readFileSync } from 'node:fs';
import createModule from './dist/sweph.mjs';
import { createSweph, DEFAULT_PLANETS } from './src/sweph.js';

// Без файлов — lite (Moshier). С файлами — full (SWIEPH).
const swe = await createSweph(createModule, { ephePath: '/ephe' });
await swe.installEphemeris({
  'sepl_18.se1': readFileSync('ephe/sepl_18.se1'),
  'semo_18.se1': readFileSync('ephe/semo_18.se1'),
});
// swe.lastFlags — фактическая маска из C (258 SWIEPH|SPEED / 260 MOSEPH|SPEED),
// swe.lastMode — 'swieph' | 'moseph' | 'mixed' | 'none'.
const startJd = swe.utcToJd({ year: 2026, month: 1, day: 1 });
const res = await swe.period({
  startJd, stepDays: 1, steps: 365, planets: DEFAULT_PLANETS,
  onProgress: ({ done, total }) => console.log(done, '/', total),
});
// res.lon / res.lat / res.speed — Float64Array(steps * planets.length)
```

Позиции всех планет на одном моменте — `swe.positions(jd, ids, lonOut, speedOut,
offset)`: один вызов вместо `position()` на каждую планету (так календарь
считает 12 планет за час).

Неравномерные моменты (exact-поиски, пакетный Newton) — `swe.positionsSeries(
jdArr, idsArr)`: `idsArr[i]` — планета для `jdArr[i]`, один переход в wasm на
всю пачку.

В Worker — `web/worker.js`: сообщения `init` / `calc` / `cancel`, обратно
`ready` / `progress` / `done` / `error`.

## Прикладной слой (`src/astro.js`)

Порт `pkg/astro` (swisseph_build): натал, синастрия, транзитный период,
аспекты, баланс, дома. Структуры ответа совпадают с `/api/v1/*`, поэтому
результат можно подставить вместо серверного.

```js
import { computeNatalPeriod } from './src/astro.js';

const res = await computeNatalPeriod(swe, {
  natal: { jd: natalJd, lat: 55.75, lon: 37.61 },
  startJd, endJd, startMs, stepHours: 24, maxOrb: 1,
  refine: 'newton',            // 'golden' — паритет с сервером, 'newton' — скорость
  timeZone: 'Europe/Moscow',
});
// res.natal, res.transits, res.aspects — как в /api/v1/natal-period
```

- `golden` — золотое сечение по секундной сетке, даты совпадают с сервером
  в пределах 1 с (паритетные тесты).
- `newton` — метод Ньютона, 4–6 вызовов вместо 20; даты отличаются до ~7 с,
  зато 1 год считается за 0,99 с даже при троттлинге ×6.

## Календарь

`src/calendar.js` — порт `pkg/astro/calendar.go`: ингрессии, станции, точные
аспекты, лунные дни, «Луна без курса» и затмения `eclS/eclL` на том же
wasm-движке (`astro_eclipse`). Год считается
один раз и кэшируется на странице; структура — компактные события
`{d,t,p,a,de,s,chS,end,r,h}` как в `/api/v1/calendar`.

```js
import { createCalendarClient } from './src/calendar.js';
const getCalendar = createCalendarClient(swe);
const events = await getCalendar({ year: 2030, month: 1, timeZone: 'UTC' });
```

## Замеры и паритет

```bash
npm i                 # playwright для замеров (браузеры уже в ~/.cache/ms-playwright)
node bench/test-ephe.mjs       # lite/full, флаг из C, шов инъекции, seas не нужен
node bench/bench.mjs           # Chromium, CPU throttling 1×/4×/6×, позиции и natal-period
node bench/bench-modes.mjs     # ×1/4/6: натал/годовой период/календарь lite vs full
node bench/accuracy-modes.mjs  # точность и сдвиг дат событий vs сервер
node bench/parity.mjs          # wasm vs нативная сборка, max |Δ|
node bench/parity-astro.mjs    # клиентский слой vs golden-фикстуры astro3d-e2e
```

Результаты — [`BENCH.md`](BENCH.md).

## Лицензия

**AGPL-3.0** — см. [`LICENSE`](LICENSE). Внутри — Swiss Ephemeris 2.10.03
(© Astrodienst AG, авторы Dieter Koch и Alois Treindl), условия и Corresponding
Source — в [`NOTICE`](NOTICE).
