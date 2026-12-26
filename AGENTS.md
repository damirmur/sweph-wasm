# AGENTS.md — sweph-wasm

Swiss Ephemeris 2.10.03 в WebAssembly: bulk-расчёты периодов для astro3d.ru.
Код, комментарии и тексты — по-русски.

## Что внутри

| Путь | Что |
|---|---|
| `third_party/swisseph/` | 9 `.c` из upstream `v2.10.3final` + `include/*.h` (не менять вручную) |
| `src/astro_wasm.c` | C-обёртка: `astro_init`, `astro_write_ephe`/`astro_remove_ephe` (MEMFS `/ephe`), `astro_last_flags` (фактический SWIEPH/MOSEPH из C), `astro_utc_to_jd`, `astro_period`, `astro_positions`, `astro_positions_series`, `astro_house_pos`, `astro_natal`, `astro_houses`, `astro_eclipse`, `astro_version` |
| `src/sweph.js` | ES-обёртка: память, пачки, прогресс, отмена, типизированные массивы, `installEphemeris()` с барьером «между расчётами», `lastFlags`/`lastMode` |
| `src/astro.js` | прикладной слой: натал, синастрия, natal-period, аспекты, баланс, дома, фигуры |
| `src/patterns.js` | фигуры Джонса и конфигурации аспектов (порт `pkg/astro/patterns.go`; на страницах — classic-скрипт `window.AstroPatterns`) |
| `src/calendar.js` | календарь: ингрессии, станции, аспекты, лунные дни, Луна без курса, затмения `eclS/eclL` |
| `web/worker.js` | Worker: `init` / `calc` / `cancel` → `ready` / `progress` / `done` / `error` |
| `web/bench.html`, `web/bench.js` | стенд для Playwright |
| `bench/bench.mjs` | Chromium + CPU throttling 1×/4×/6×, позиции и natal-period |
| `bench/bench-modes.mjs` | Chromium ×1/4/6: натал, годовой период, календарь в lite/full |
| `bench/accuracy-modes.mjs` | Точность lite/full и сдвиг дат событий vs сервер |
| `bench/ephe.mjs` | Загрузка `sepl_18.se1` + `semo_18.se1` в node-тестах |
| `bench/test-ephe.mjs` | Старт без data, флаг из C, lite/full, шов инъекции, seas не нужен |
| `bench/parity.mjs` | wasm vs нативная сборка той же обёртки |
| `bench/parity-astro.mjs` | клиентский слой vs golden-фикстуры astro3d-e2e |
| `bench/parity-patterns.mjs` | `patterns.js` vs Go `pkg/astro/patterns.go` (JSON побайтово) |
| `bench/parity-calendar.mjs` | календарь vs golden `calendar-november` |
| `bench/parity-eclipses.mjs` | затмения 2026–2027 против серверного `calendar/v2` |
| `bench/parity-calendar-year.mjs` | год клиента vs сервер (2030) |
| `bench/parity-period-chunks.mjs` | кусочный период (воркеры) vs последовательный |
| `bench/parity-helio.mjs` | гелиоцентрический период (flag=268) vs живой astro-core |
| `bench/native_cli.c` | нативный CLI для паритета |

## Орбисы по аспектам (18.12.2026)

`src/astro.js` принимает `orbMap` / `houseOrbMap` ({угол: орб}) в
`computeNatal`/`computeSynastry`/`periodContext`/`computeNatalPeriod`; `scanPeriod`
использует `cfg.orb` для входа/выхода, а не единый `maxOrb`. `ASPECT_NAMES` и
`ASTRO_META.aspects` знают 45° и 150°. `src/calendar.js` принимает `orbMap` и
включает его в ключ кэша. Копии в `html/js/lib/sweph/` должны совпадать.

## Сборка и проверка

```bash
./scripts/build-wasm.sh      # emcc, dist/sweph.{mjs,wasm} (без эфемерид)
./scripts/build-native.sh    # gcc, dist/native/astro-bench
node bench/test-ephe.mjs     # lite/full, флаг C, шов, без seas
node bench/parity.mjs        # max |Δ| wasm vs native, порог 1e-9°
node bench/parity-astro.mjs  # клиентский слой vs golden-фикстуры astro3d-e2e
node bench/parity-patterns.mjs # фигуры Джонса/конфигурации vs Go (побайтово)
node bench/parity-calendar.mjs      # календарь vs golden-фикстура
node bench/parity-eclipses.mjs      # затмения 2026–2027 vs серверный эталон
node bench/parity-calendar-year.mjs # год клиента vs сервер
node bench/parity-period-chunks.mjs  # кусочный период vs последовательный
node bench/parity-helio.mjs          # гелио (flag=268) vs astro-core :8084
node bench/bench.mjs         # замеры в Chromium (нужен playwright)
```

`emcc` берётся из `EMSDK_DIR` (по умолчанию `/tmp/opencode/emsdk`); если его нет —
`git clone https://github.com/emscripten-core/emsdk && ./emsdk install latest`.

## Правила

- Версия SE фиксируется тегом `v2.10.3final`: менять `third_party/swisseph` и
  `include/` только вместе, затем прогонять `bench/parity.mjs` — паритет с
  нативной сборкой должен остаться на уровне 1e-9°.
- Эфемериды `.se1` в git не хранятся (данные Astrodienst ~1,8 МБ); их готовит
  `scripts/prepare-ephe.sh` (`sepl_18.se1`, `semo_18.se1`; `seas_18.se1` не
  нужен — астероиды клиент не запрашивает). В сборку они не вшиваются:
  `installEphemeris` пишет их в MEMFS только между расчётами (иначе период
  мог бы смешать Moshier и SWIEPH).
- В C-цикле никаких аллокаций и JSON: только запись в переданные массивы.
  Всё, что можно посчитать в JS (аспекты, форматирование), — не в C.
- Между пачками `sweph.js` уступает событийный цикл только при наличии
  `AbortSignal` — иначе замер перестаёт быть чистым.
- `computeNatalPeriod` по умолчанию `refine: 'golden'` — это паритет с сервером
  (±1 с). `refine: 'newton'` быстрее в ~3 раза, но даёт до ±7 с и может
  добавить/убрать событие на границе периода; для golden-тестов его не включать.
- Любая правка `src/astro.js` проверяется `node bench/parity-astro.mjs`:
  натал, синастрия и natal-period должны совпасть с эталонами (1e-3°, даты ±1 с).
- Любая правка `src/patterns.js` (порт `pkg/astro/patterns.go`) проверяется
  `node bench/parity-patterns.mjs`: JSON фигур совпадает с Go побайтово, пороги
  и `PatternsSchema` менять одновременно в обоих репозиториях.
- Лицензия AGPL-3.0; любые новые бинарники (wasm, .data) должны сопровождаться
  исходниками этого репозитория и `NOTICE`.
