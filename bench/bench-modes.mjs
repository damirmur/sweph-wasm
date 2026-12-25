/**
 * bench-modes.mjs — замеры lite (Moshier) и full (SWIEPH) в Chromium
 * с троттлингом CPU ×1/×4/×6: одиночная карта, годовой период, календарь.
 *
 *   node bench/bench-modes.mjs
 *
 * Перед запуском нужны dist/* и ephe/{sepl_18.se1,semo_18.se1}
 * (./scripts/build-wasm.sh, ./scripts/prepare-ephe.sh), а также playwright.
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.BENCH_PORT || 18100);
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.wasm': 'application/wasm',
	'.json': 'application/json',
	'.se1': 'application/octet-stream',
};

function serve() {
	const server = http.createServer(async (req, res) => {
		try {
			const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
			let p = decodeURIComponent(url.pathname);
			if (p === '/') p = '/web/bench.html';
			const file = path.join(root, p);
			if (!file.startsWith(root + path.sep)) {
				res.writeHead(403);
				res.end('forbidden');
				return;
			}
			const buf = await readFile(file);
			res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
			res.end(buf);
		} catch {
			res.writeHead(404);
			res.end('not found');
		}
	});
	return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const server = await serve();
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const rates = [1, 4, 6];
const scenarios = [
	{ scenario: 'natal', repeats: 5 },
	{ scenario: 'period', refine: 'newton' },
	{ scenario: 'calendar' },
];
const rows = [];
try {
	for (const rate of rates) {
		const context = await browser.newContext();
		const page = await context.newPage();
		const cdp = await context.newCDPSession(page);
		await cdp.send('Emulation.setCPUThrottlingRate', { rate });
		page.on('console', (m) => {
			if (m.type() === 'error') console.error('[page]', m.text());
		});
		await page.goto(`http://127.0.0.1:${PORT}/web/bench.html`, { waitUntil: 'load' });
		await page.waitForFunction('window.benchReady === true', null, { timeout: 180000 });
		for (const sc of scenarios) {
			for (const mode of ['lite', 'full']) {
				const r = await page.evaluate(({ sc, mode }) => window.runModeBench({ ...sc, mode }), { sc, mode });
				rows.push({ rate, ...r });
				console.log(`×${rate}  ${sc.scenario.padEnd(8)}  ${mode.padEnd(4)}  ${Math.round(r.ms)} мс  событий ${r.events}  флаги ${r.flags}`);
			}
		}
		await context.close();
	}
} finally {
	await browser.close();
	server.close();
}

console.log('\nJSON:');
console.log(JSON.stringify(rows, null, 2));
console.log('\nMarkdown:');
console.log('| CPU | Сценарий | Режим | Время, мс | Событий |');
console.log('|---|---|---|---|---|');
for (const r of rows) {
	console.log(`| ×${r.rate} | ${r.scenario} | ${r.mode} | ${Math.round(r.ms)} | ${r.events} |`);
}
