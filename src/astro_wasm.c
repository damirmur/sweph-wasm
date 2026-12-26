/*
 * astro_wasm.c — обёртка Swiss Ephemeris для WebAssembly.
 *
 * Смысл: не гонять JSON на каждый шаг. JS выделяет типизированные массивы,
 * C-цикл пишет в них долготы/широты/скорости, наружу уходит только результат.
 *
 * Сборка: scripts/build-wasm.sh (emcc) и scripts/build-native.sh (gcc).
 * Единицы: jd — юлианская дата UT, шаг — сутки (дробные допустимы),
 * долготы/широты — градусы, скорость — градусы в сутки.
 */
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

#include "swephexp.h"

/* calc_flags — флаги расчёта. 0 означает прежнее поведение (SWIEPH|SPEED),
 * чтобы старые вызовы без параметра не меняли результат. */
static int calc_flags(int32_t flags) {
	return flags ? (int)flags : (SEFLG_SWIEPH | SEFLG_SPEED);
}

/* Фактические флаги последнего вызова расчёта: swe_calc_ut возвращает маску,
 * где эфемеридный бит (SWIEPH/MOSEPH) — тот, что реально использован. Если
 * в одной пачке часть планет ушла на Moshier, в маске будут оба бита. */
static int32_t g_last_flags = 0;

int32_t astro_last_flags(void) {
	return g_last_flags;
}

/* Средний узел и Лилит (SE_MEAN_NODE, SE_MEAN_APOG) считаются по
 * аналитическим формулам без файлов .se1 и сохраняют запрошенный бит
 * SWIEPH даже при отсутствии эфемерид. В фактический режим расчёта их
 * флаги не включаем: иначе маска выглядела бы «mixed». */
static int ephe_flag_relevant(int32_t id) {
	/* id < 0 — служебные тела вроде SE_ECL_NUT (-1): наклон эклиптики не
	 * зависит от файлов .se1, но swe_calc_ut возвращает для них запрошенный
	 * бит SWIEPH и портит фактическую маску (computeSynastry зовёт id=-1). */
	return id >= 0 && id != SE_MEAN_NODE && id != SE_MEAN_APOG;
}

/* Не затирать прежнюю фактическую маску, если в вызове не было ни одного
 * эфемеридно-зависимого тела (например, вычисление наклона SE_ECL_NUT). */
static void remember_flags(int32_t seen) {
	if (seen) g_last_flags = seen;
}

/* astro_init — задать путь к файлам эфемерид в виртуальной ФС Emscripten.
 * В браузере это "/ephe" (файлы пишет astro_write_ephe), в нативном CLI — обычный. */
void astro_init(const char *ephe_path) {
	g_last_flags = 0;
	swe_set_ephe_path((char *)ephe_path);
}

/* astro_write_ephe — записать файл эфемерид в ФС (MEMFS в wasm).
 * Каталоги по пути создаются (mkdir -p). Возвращает 0 или отрицательный код.
 * Вызывается из JS только между расчётами: во время period/positions файлы
 * не меняются, поэтому один расчёт не смешивает Moshier и .se1. */
int astro_write_ephe(const char *path, const void *data, int len) {
	char parent[512];
	char *p;
	size_t plen;
	FILE *f;
	size_t written;
	int close_rc;

	if (path == NULL || path[0] != '/' || data == NULL || len < 0) {
		return -1;
	}
	plen = strlen(path);
	if (plen >= sizeof(parent)) {
		return -2;
	}
	memcpy(parent, path, plen + 1);
	p = strrchr(parent, '/');
	if (p == NULL) {
		return -1;
	}
	if (p == parent) {
		parent[1] = '\0';
	} else {
		*p = '\0';
	}
	for (p = parent + 1; *p; p++) {
		if (*p == '/') {
			*p = '\0';
			if (mkdir(parent, 0777) != 0 && errno != EEXIST) {
				return -3;
			}
			*p = '/';
		}
	}
	if (parent[0] && mkdir(parent, 0777) != 0 && errno != EEXIST) {
		return -3;
	}
	f = fopen(path, "wb");
	if (f == NULL) {
		return -4;
	}
	written = len > 0 ? fwrite(data, 1, (size_t)len, f) : 0;
	close_rc = fclose(f);
	if (written != (size_t)len || close_rc != 0) {
		remove(path);
		return -5;
	}
	return 0;
}

int astro_remove_ephe(const char *path) {
	if (path == NULL) {
		return -1;
	}
	return remove(path) == 0 ? 0 : -1;
}

/* astro_utc_to_jd — UTC → юлианская дата UT (с leap seconds внутри SE).
 * Возвращает 0 при ошибке (валидные JD для нашей эпохи всегда > 0). */
double astro_utc_to_jd(int year, int month, int day, int hour, int minute, double second) {
	double dret[2];
	char serr[256];
	serr[0] = '\0';
	if (swe_utc_to_jd(year, month, day, hour, minute, second, SE_GREG_CAL, dret, serr) < 0) {
		return 0.0;
	}
	return dret[1]; /* dret[0] — ET, dret[1] — UT */
}

/* astro_period — позиции планет на n_steps срезах, начиная с jd_start.
 * ids — массив идентификаторов SE (0=Солнце, 1=Луна, ...).
 * flags — флаги SE (0 = SWIEPH|SPEED); SEFLG_HELCTR включает гелиоцентрический
 * режим. lon/lat/speed — массивы длины n_steps*n_ids, построчно
 * (срез × планета). Возвращает число посчитанных срезов; отрицательное —
 * номер сбойного элемента (step*n_ids + k + 1), чтобы JS понял, на чём
 * остановились. */
int astro_period(double jd_start, double step_days, int n_steps,
                 const int32_t *ids, int n_ids, int32_t flags,
                 double *lon, double *lat, double *speed) {
	int iflags = calc_flags(flags);
	int32_t seen = 0;
	char serr[256];
	int step, k;
	for (step = 0; step < n_steps; step++) {
		double jd = jd_start + (double)step * step_days;
		for (k = 0; k < n_ids; k++) {
			double xx[6];
			int32_t r;
			serr[0] = '\0';
			r = swe_calc_ut(jd, ids[k], iflags, xx, serr);
			if (r < 0) {
				remember_flags(seen);
				return -(step * n_ids + k + 1);
			}
			if (ephe_flag_relevant(ids[k])) {
				seen |= r;
			}
			{
				size_t o = (size_t)step * (size_t)n_ids + (size_t)k;
				lon[o] = xx[0];
				lat[o] = xx[1];
				speed[o] = xx[3];
			}
		}
	}
	remember_flags(seen);
	return n_steps;
}

/* astro_positions_series — позиции для произвольного набора моментов.
 * jd[i] — юлианская дата, ids[i] — планета именно для этой точки (по одной
 * на точку, поэтому можно смешивать планеты и неравномерные даты).
 * Нужен, чтобы отдать тысячи точек exact-поисков или часовой проход
 * календаря одним переходом JS↔wasm. flags — флаги SE (0 = SWIEPH|SPEED).
 * Возвращает n или -(i+1) на сбое. */
int astro_positions_series(const double *jd, const int32_t *ids, int n,
                           int32_t flags, double *lon, double *lat, double *speed) {
	char serr[256];
	int32_t seen = 0;
	int i;
	int iflags = calc_flags(flags);
	for (i = 0; i < n; i++) {
		double xx[6];
		int32_t r;
		serr[0] = '\0';
		r = swe_calc_ut(jd[i], ids[i], iflags, xx, serr);
		if (r < 0) {
			remember_flags(seen);
			return -(i + 1);
		}
		if (ephe_flag_relevant(ids[i])) {
			seen |= r;
		}
		lon[i] = xx[0];
		lat[i] = xx[1];
		speed[i] = xx[3];
	}
	remember_flags(seen);
	return n;
}

/* astro_positions — позиции на одном срезе: пачка планет за один вызов.
 * Используется и для уточнения точных аспектов (одна планета), и для часового
 * прохода календаря (все 12 планет за час). Та же семантика, что у
 * astro_period с n_steps=1, но без цикла по срезам. flags — флаги SE. */
int astro_positions(double jd_ut, const int32_t *ids, int n_ids,
                    int32_t flags, double *lon, double *lat, double *speed) {
	char serr[256];
	int32_t seen = 0;
	int k;
	int iflags = calc_flags(flags);
	for (k = 0; k < n_ids; k++) {
		double xx[6];
		int32_t r;
		serr[0] = '\0';
		r = swe_calc_ut(jd_ut, ids[k], iflags, xx, serr);
		if (r < 0) {
			remember_flags(seen);
			return -(k + 1);
		}
		if (ephe_flag_relevant(ids[k])) {
			seen |= r;
		}
		lon[k] = xx[0];
		lat[k] = xx[1];
		speed[k] = xx[3];
	}
	remember_flags(seen);
	return n_ids;
}

/* astro_house_pos — номер дома для уже посчитанной позиции (для синастрии:
 * планеты второй карты ставятся в дома первой). */
int astro_house_pos(double armc, double geolat, double eps, int hsys,
                    double lon, double lat) {
	double xx[6];
	char serr[256];
	xx[0] = lon;
	xx[1] = lat;
	xx[2] = 0.0;
	xx[3] = 0.0;
	xx[4] = 0.0;
	xx[5] = 0.0;
	serr[0] = '\0';
	return (int)swe_house_pos(armc, geolat, eps, hsys, xx, serr);
}

/* astro_natal — натальная карта: дома + планеты с номерами домов.
 * cusps — 13 double (1..12), ascmc — 10 double; массивы планет — n_ids.
 * Возвращает 0 или отрицательный номер сбойной планеты. */
int astro_natal(double jd_ut, double geolat, double geolon, int hsys,
                const int32_t *ids, int n_ids,
                double *cusps, double *ascmc,
                double *lon, double *lat, double *speed, int *house) {
	double cusp[13];
	double angles[10];
	double armc, eps[6];
	char serr[256];
	int32_t seen = 0;
	int k;

	serr[0] = '\0';
	if (swe_houses(jd_ut, geolat, geolon, hsys, cusp, angles) < 0) {
		return -1;
	}
	memcpy(cusps, cusp, sizeof(cusp));
	memcpy(ascmc, angles, sizeof(angles));
	armc = angles[2];

	serr[0] = '\0';
	if (swe_calc_ut(jd_ut, SE_ECL_NUT, SEFLG_SWIEPH, eps, serr) < 0) {
		return -1;
	}

	for (k = 0; k < n_ids; k++) {
		double xx[6];
		int32_t r;
		serr[0] = '\0';
		r = swe_calc_ut(jd_ut, ids[k], SEFLG_SWIEPH | SEFLG_SPEED, xx, serr);
		if (r < 0) {
			remember_flags(seen);
			return -(k + 1);
		}
		if (ephe_flag_relevant(ids[k])) {
			seen |= r;
		}
		lon[k] = xx[0];
		lat[k] = xx[1];
		speed[k] = xx[3];
		house[k] = (int)swe_house_pos(armc, geolat, eps[0], hsys, xx, serr);
	}
	remember_flags(seen);
	return 0;
}

/* astro_houses — куспиды и углы домов. cusps — 13 double (индекс 1..12),
 * ascmc — 10 double (Asc, MC, ARMC, Vertex, ...). Возвращает код swe_houses. */
int astro_houses(double jd_ut, double geolat, double geolon, int hsys,
                 double *cusps, double *ascmc) {
	double cusp[13];
	double angles[10];
	int r = swe_houses(jd_ut, geolat, geolon, hsys, cusp, angles);
	if (r < 0) {
		return r;
	}
	memcpy(cusps, cusp, sizeof(cusp));
	memcpy(ascmc, angles, sizeof(angles));
	return r;
}


/* Коды видов затмений для JS: 1 total, 2 annular, 3 hybrid, 4 partial,
 * 5 penumbral — те же строки, что в eclipseSolarKind/eclipseLunarKind
 * (swisseph_build/pkg/astro/eclipses.go). */
static int eclipse_kind_code(int32_t flags, int lunar) {
	if (!lunar) {
		if (flags & SE_ECL_TOTAL) {
			return 1;
		}
		if (flags & SE_ECL_ANNULAR_TOTAL) {
			return 3;
		}
		if (flags & SE_ECL_ANNULAR) {
			return 2;
		}
		if (flags & SE_ECL_PARTIAL) {
			return 4;
		}
		return 4;
	}
	if (flags & SE_ECL_TOTAL) {
		return 1;
	}
	if (flags & SE_ECL_PARTIAL) {
		return 4;
	}
	return 5;
}

/* JD UT → unix-ms UTC через swe_jdut1_to_utc (как jdToUTC в Go)
 * с гражданской арифметикой дней до 1970-01-01. Секунды целые — даты
 * событий календаря всё равно форматируются до минуты. */
static double eclipse_utc_ms(double jd) {
	int32_t year = 0, month = 0, day = 0, hour = 0, minute = 0;
	double dsec = 0.0;
	long y, m, d, era, yoe, doy, doe, days;
	int sec;
	swe_jdut1_to_utc(jd, SE_GREG_CAL, &year, &month, &day, &hour, &minute, &dsec);
	if (year == 0) {
		return 0.0;
	}
	y = year;
	m = month;
	d = day;
	if (m <= 2) {
		y -= 1;
		m += 12;
	}
	era = (y >= 0 ? y : y - 399) / 400;
	yoe = y - era * 400;
	doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
	doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
	days = era * 146097 + doe - 719468;
	sec = dsec > 0 ? (int)dsec : 0;
	return ((double)days * 86400.0 + (double)hour * 3600.0 +
		(double)minute * 60.0 + (double)sec) * 1000.0;
}

/* astro_eclipse — ближайшее солнечное (lunar=0) или лунное (lunar=1)
 * затмение после jd_start. out[0] — JD максимума, out[1] — долгота Солнца,
 * out[2] — долгота Луны, out[3] — unix-ms UTC максимума.
 * Возвращает код вида 1..5 (см. eclipse_kind_code), 0 — не найдено,
 * отрицательное — ошибка SE. Флаги последнего расчёта не меняет: его
 * фиксирует astro_last_flags только для планетных вызовов. */
int astro_eclipse(int lunar, double jd_start, int32_t flags, double *out) {
	double tret[10];
	double xs[6];
	double xm[6];
	char serr[256];
	int32_t retflag;
	int iflag = flags ? (int)flags : SEFLG_SWIEPH;
	int32_t r;
	if (out == NULL) {
		return -1;
	}
	serr[0] = '\0';
	if (lunar) {
		retflag = swe_lun_eclipse_when(jd_start, iflag, 0, tret, 0, serr);
	} else {
		retflag = swe_sol_eclipse_when_glob(jd_start, iflag, 0, tret, 0, serr);
	}
	if (retflag < 0) {
		return (int)retflag;
	}
	if (tret[0] <= 0) {
		return 0;
	}
	serr[0] = '\0';
	r = swe_calc_ut(tret[0], SE_SUN, SEFLG_SWIEPH, xs, serr);
	if (r < 0) {
		return (int)r;
	}
	serr[0] = '\0';
	r = swe_calc_ut(tret[0], SE_MOON, SEFLG_SWIEPH, xm, serr);
	if (r < 0) {
		return (int)r;
	}
	out[0] = tret[0];
	out[1] = xs[0];
	out[2] = xm[0];
	out[3] = eclipse_utc_ms(tret[0]);
	return eclipse_kind_code(retflag, lunar);
}

/* astro_version — версия Swiss Ephemeris в буфер (например, "2.10.03"). */
void astro_version(char *buf) {
	swe_version(buf);
}
