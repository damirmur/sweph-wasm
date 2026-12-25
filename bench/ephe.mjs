/**
 * ephe.mjs — загрузка файлов .se1 для тестов/замеров узла.
 *
 * В браузере файлы качает client.js и пишет в MEMFS через installEphemeris;
 * в node-тестах читаем те же sepl_18.se1 + semo_18.se1 из ../ephe/.
 * seas_18.se1 не нужен: клиентский набор планет 0..10,12.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EPHE_FILES = ['sepl_18.se1', 'semo_18.se1'];

export function loadEpheFiles(dir = process.env.EPHE_DIR || path.join(root, 'ephe')) {
	const files = {};
	for (const name of EPHE_FILES) files[name] = readFileSync(path.join(dir, name));
	return files;
}

/** Ставит полные .se1 в движок и проверяет, что оба файла реально в MEMFS. */
export async function installEphe(swe, dir) {
	const files = loadEpheFiles(dir);
	await swe.installEphemeris(files);
	if (!swe.hasEphemeris('sepl_18.se1') || !swe.hasEphemeris('semo_18.se1')) {
		throw new Error('эфемериды не установились в MEMFS: ' + swe.installedEphemeris.join(','));
	}
	if (swe.lastMode === 'mixed') {
		throw new Error('эфемериды: смешанный режим SWIEPH/MOSEPH после установки');
	}
	return files;
}
