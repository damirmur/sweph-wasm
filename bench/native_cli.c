/*
 * native_cli.c — нативная сборка той же обёртки для проверки паритета с wasm.
 *
 *   ./dist/native/astro-bench [--flags N] <ephe> <jd_start> <step_days> <steps> <id> [id...]
 *
 * Печатает JSON: {"version":"2.10.03","steps":N,"n":K,"data":[jd,lon,lat,speed,...]}
 * Порядок data — построчно: срез × планета (как в astro_period).
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "swephexp.h"

void astro_init(const char *ephe_path);
void astro_version(char *buf);
int astro_period(double jd_start, double step_days, int n_steps,
                 const int32_t *ids, int n_ids, int32_t flags,
                 double *lon, double *lat, double *speed);

int main(int argc, char **argv) {
	int i, n, steps, rc, argi = 1;
	int32_t flags = 0;
	double jd, step;
	int32_t *ids;
	double *lon, *lat, *speed;
	char version[256];

	/* --flags N — флаги SE (0 = SWIEPH|SPEED, 2|8|256 — гелиоцентрический). */
	if (argc > 2 && strcmp(argv[argi], "--flags") == 0) {
		flags = (int32_t)atoi(argv[argi + 1]);
		argi += 2;
	}
	if (argc - argi < 5) {
		fprintf(stderr, "usage: %s [--flags N] <ephe> <jd_start> <step_days> <steps> <id> [id...]\n", argv[0]);
		return 2;
	}
	astro_init(argv[argi]);
	jd = atof(argv[argi + 1]);
	step = atof(argv[argi + 2]);
	steps = atoi(argv[argi + 3]);
	n = argc - argi - 4;

	ids = (int32_t *)malloc(sizeof(int32_t) * (size_t)n);
	lon = (double *)malloc(sizeof(double) * (size_t)n * (size_t)steps);
	lat = (double *)malloc(sizeof(double) * (size_t)n * (size_t)steps);
	speed = (double *)malloc(sizeof(double) * (size_t)n * (size_t)steps);
	if (!ids || !lon || !lat || !speed) {
		fprintf(stderr, "oom\n");
		return 3;
	}
	for (i = 0; i < n; i++) {
		ids[i] = (int32_t)atoi(argv[argi + 4 + i]);
	}

	rc = astro_period(jd, step, steps, ids, n, flags, lon, lat, speed);
	if (rc < 0) {
		fprintf(stderr, "astro_period failed at %d\n", -rc);
		return 4;
	}

	astro_version(version);
	printf("{\"version\":\"%s\",\"steps\":%d,\"n\":%d,\"data\":[", version, steps, n);
	for (i = 0; i < steps * n; i++) {
		if (i) printf(",");
		printf("%.17g,%.17g,%.17g,%.17g", jd + (double)(i / n) * step, lon[i], lat[i], speed[i]);
	}
	printf("]}\n");

	free(ids);
	free(lon);
	free(lat);
	free(speed);
	return 0;
}
