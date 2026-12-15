/**
 * parity-patterns.mjs — паритет клиентского детектора фигур (src/patterns.js
 * через src/astro.js) с Go pkg/astro/patterns.go.
 *
 * Эталонные ответы сняты с Go DetectPatterns/DetectPatternsWith (schema=1):
 * все 7 типов Джонса, bucket на базе bowl/locomotive, пограничный ambiguous,
 * все конфигурации, усечение по лимиту. Сравнение — побайтовое по JSON:
 * порядок ключей и чисел должен совпадать, иначе промпт и клиент разойдутся.
 *
 *   node bench/parity-patterns.mjs
 */
import { computePatterns } from '../src/astro.js';

const fixtures = [
	{ name: 'bundle', lons: [10, 15, 20, 30, 40, 50, 60, 70, 80, 100], want: `{"schema":1,"jones":{"type":"bundle","span":90,"gap":270,"ambiguous":[]},"configurations":[{"type":"stellium","planets":["Sun","Moon","Mercury"],"sign":"Aries","strength":0.67},{"type":"stellium","planets":["Saturn","Uranus","Neptune"],"sign":"Gemini","strength":0.33},{"type":"stellium","planets":["Venus","Mars","Jupiter"],"sign":"Taurus","strength":0.33}]}` },
	{ name: 'bowl', lons: [0, 15, 30, 45, 60, 75, 90, 105, 120, 150], want: `{"schema":1,"jones":{"type":"bowl","span":150,"gap":210,"ambiguous":[]},"configurations":[]}` },
	{ name: 'locomotive', lons: [0, 25, 50, 75, 100, 125, 150, 175, 200, 205], want: `{"schema":1,"jones":{"type":"locomotive","span":205,"gap":155,"ambiguous":[]},"configurations":[]}` },
	{ name: 'bucket_bowl', lons: [15, 40, 22, 60, 310, 95, 130, 150, 170, 110], want: `{"schema":1,"jones":{"type":"bucket","base":"bowl","handle":"Mars","span":155,"gap":140,"gaps":[140,65],"ambiguous":[]},"configurations":[{"type":"t_square","planets":["Moon","Mars","Saturn"],"apex":"Moon","strength":1}]}` },
	{ name: 'bucket_locomotive', lons: [0, 24, 48, 72, 295, 96, 120, 144, 170, 195], want: `{"schema":1,"jones":{"type":"bucket","base":"locomotive","handle":"Mars","span":195,"gap":100,"gaps":[100,65],"ambiguous":[]},"configurations":[]}` },
	{ name: 'seesaw', lons: [0, 10, 20, 30, 40, 180, 190, 200, 210, 220], want: `{"schema":1,"jones":{"type":"seesaw","span":220,"gap":140,"ambiguous":[]},"configurations":[{"type":"stellium","planets":["Jupiter","Saturn","Uranus"],"sign":"Libra","strength":0.33},{"type":"stellium","planets":["Sun","Moon","Mercury"],"sign":"Aries","strength":0.33}]}` },
	{ name: 'splash', lons: [0, 36, 72, 108, 144, 180, 216, 252, 288, 324], want: `{"schema":1,"jones":{"type":"splash","span":324,"gap":36,"ambiguous":[]},"configurations":[]}` },
	{ name: 'splay', lons: [0, 10, 20, 100, 110, 125, 205, 215, 295, 305], want: `{"schema":1,"jones":{"type":"splay","span":280,"gap":80,"ambiguous":[]},"configurations":[{"type":"t_square","planets":["Jupiter","Uranus","Pluto"],"apex":"Uranus","strength":1},{"type":"stellium","planets":["Sun","Moon","Mercury"],"sign":"Aries","strength":0.33}]}` },
	{ name: 'ambiguous_bowl', lons: [0, 15, 30, 45, 60, 80, 100, 125, 150, 185], want: `{"schema":1,"jones":{"type":"locomotive","span":185,"gap":175,"ambiguous":["bowl"]},"configurations":[]}` },
	{ name: 't_square', lons: [0, 320, 352, 102, 92, 149, 182, 350, 84, 66], want: `{"schema":1,"jones":{"type":"splay","span":222,"gap":138,"ambiguous":["locomotive","seesaw"]},"configurations":[{"type":"t_square","planets":["Sun","Mars","Saturn"],"apex":"Mars","strength":0.5}]}` },
	{ name: 'grand_trine', lons: [0, 120, 151, 320, 352, 240, 102, 149, 350, 84], want: `{"schema":1,"jones":{"type":"bucket","base":"locomotive","handle":"Jupiter","span":191,"gap":89,"gaps":[89,80],"ambiguous":[]},"configurations":[{"type":"grand_trine","planets":["Sun","Moon","Jupiter"],"strength":1}]}` },
	{ name: 'grand_cross', lons: [0, 90, 352, 22, 180, 270, 232, 156, 68, 121], want: `{"schema":1,"jones":{"type":"splay","span":278,"gap":82,"ambiguous":[]},"configurations":[{"type":"grand_cross","planets":["Sun","Moon","Mars","Jupiter"],"strength":1},{"type":"t_square","planets":["Moon","Mars","Jupiter"],"apex":"Mars","strength":1},{"type":"t_square","planets":["Sun","Mars","Jupiter"],"apex":"Jupiter","strength":1},{"type":"t_square","planets":["Sun","Moon","Jupiter"],"apex":"Sun","strength":1},{"type":"t_square","planets":["Sun","Moon","Mars"],"apex":"Moon","strength":1}]}` },
	{ name: 'kite', lons: [0, 120, 162, 224, 300, 240, 157, 291, 191, 73], want: `{"schema":1,"jones":{"type":"splay","span":287,"gap":73,"ambiguous":[]},"configurations":[{"type":"kite","planets":["Sun","Moon","Mars","Jupiter"],"apex":"Mars","strength":1},{"type":"grand_trine","planets":["Sun","Moon","Jupiter"],"strength":1}]}` },
	{ name: 'yod', lons: [0, 150, 245, 292, 210, 165, 112, 280, 180, 256], want: `{"schema":1,"jones":{"type":"bucket","base":"bowl","handle":"Sun","span":180,"gap":112,"gaps":[112,68],"ambiguous":[]},"configurations":[{"type":"yod","planets":["Sun","Moon","Mars"],"apex":"Sun","strength":1}]}` },
	{ name: 'stellium', lons: [335, 345, 350, 31, 108, 293, 304, 139, 131, 245], want: `{"schema":1,"jones":{"type":"splay","span":254,"gap":106,"ambiguous":["bucket"]},"configurations":[{"type":"stellium","planets":["Sun","Moon","Mercury"],"sign":"Pisces","strength":0.5}]}` },
	{ name: 'cap2', lons: [0, 90, 352, 22, 180, 270, 232, 156, 68, 121], cfg: { maxConfigurations: 2 }, want: `{"schema":1,"jones":{"type":"splay","span":278,"gap":82,"ambiguous":[]},"configurations":[{"type":"grand_cross","planets":["Sun","Moon","Mars","Jupiter"],"strength":1},{"type":"t_square","planets":["Moon","Mars","Jupiter"],"apex":"Mars","strength":1}],"truncated":true}` },
	{ name: 'bundle_120', lons: [0, 10, 20, 30, 40, 50, 60, 70, 80, 120], want: `{"schema":1,"jones":{"type":"bundle","span":120,"gap":240,"ambiguous":["bowl","bucket"]},"configurations":[{"type":"stellium","planets":["Saturn","Uranus","Neptune"],"sign":"Gemini","strength":0.33},{"type":"stellium","planets":["Sun","Moon","Mercury"],"sign":"Aries","strength":0.33},{"type":"stellium","planets":["Venus","Mars","Jupiter"],"sign":"Taurus","strength":0.33}]}` },
	{ name: 'bowl_180', lons: [0, 20, 40, 60, 80, 100, 120, 140, 160, 180], want: `{"schema":1,"jones":{"type":"bowl","span":180,"gap":180,"ambiguous":["locomotive"]},"configurations":[]}` },
	{ name: 'locomotive_240', lons: [0, 25, 50, 75, 100, 125, 150, 175, 200, 240], want: `{"schema":1,"jones":{"type":"locomotive","span":240,"gap":120,"ambiguous":["splay","bucket"]},"configurations":[{"type":"grand_trine","planets":["Sun","Jupiter","Pluto"],"strength":0.17}]}` },
	{ name: 'splash_59_9', lons: [0, 33, 66, 100, 133, 166, 200, 233, 266, 300.1], want: `{"schema":1,"jones":{"type":"splash","span":300.1,"gap":59.9,"ambiguous":["splay"]},"configurations":[]}` },
	{ name: 'bucket_min_50', lons: [0, 24, 48, 72, 96, 120, 144, 168, 210, 260], want: `{"schema":1,"jones":{"type":"bucket","base":"locomotive","handle":"Pluto","span":210,"gap":100,"gaps":[100,50],"ambiguous":["splay"]},"configurations":[{"type":"grand_trine","planets":["Moon","Saturn","Pluto"],"strength":0.33}]}` },
	{ name: 'ambiguous_shift_0', lons: [0, 15, 30, 45, 60, 80, 100, 125, 150, 185], cfg: { ambiguousShift: 0 }, want: `{"schema":1,"jones":{"type":"locomotive","span":185,"gap":175,"ambiguous":[]},"configurations":[]}` },
];

let fails = 0;

for (const f of fixtures) {
	const planets = f.lons.map((lon, id) => ({ id, lon }));
	const got = JSON.stringify(computePatterns(planets, f.cfg));
	if (got !== f.want) {
		fails++;
		console.log(`FAIL ${f.name}`);
		console.log(`  want: ${f.want}`);
		console.log(`  got:  ${got}`);
	}
}

// Узлы, Лилит и дубли id не влияют на результат (как в Go).
{
	const base = fixtures.find((f) => f.name === 'bucket_bowl');
	const planets = base.lons.map((lon, id) => ({ id, lon }));
	planets.push({ id: 10, lon: 0 }, { id: 11, lon: 180 }, { id: 12, lon: 270 }, { id: 0, lon: 123 });
	const got = JSON.stringify(computePatterns(planets));
	if (got !== base.want) {
		fails++;
		console.log('FAIL non-planets/duplicate ids');
		console.log(`  want: ${base.want}`);
		console.log(`  got:  ${got}`);
	}
}

// Вход в формате API [id, [lon, speed]] даёт тот же результат.
{
	const base = fixtures.find((f) => f.name === 'bucket_bowl');
	const apiPlanets = base.lons.map((lon, id) => [id, [lon, 1]]);
	const got = JSON.stringify(computePatterns(apiPlanets));
	if (got !== base.want) {
		fails++;
		console.log('FAIL API pairs input');
		console.log(`  want: ${base.want}`);
		console.log(`  got:  ${got}`);
	}
}

// Меньше 3 тел — пустой schema=1 без фигур.
{
	const got = JSON.stringify(computePatterns([{ id: 0, lon: 10 }]));
	const want = '{"schema":1,"jones":{"type":"","span":0,"gap":0,"ambiguous":[]},"configurations":[]}';
	if (got !== want) {
		fails++;
		console.log('FAIL too few bodies', got);
	}
}

if (fails) {
	console.log(`\nПРОВАЛЕНО: ${fails}`);
	process.exit(1);
}
console.log(`фигуры: паритет ${fixtures.length + 3} проверок — ок`);
