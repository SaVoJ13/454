// Захист математики: SHA-256 заморожених файлів (CRLF -> LF перед хешуванням).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const LOCKED = {
  'js/calc.js': '4643532fee901eca6335ba970ac0feb45247949504396f6107dfdb9de74b87e3',   // оновлено за рішенням власника 2026-12-09, гілка feature/ppk-employer-tax
  'js/pit.js': '71eec284ed07995761c65f7ec97f392353eaf3d6cd90ff657bf97c1d708499c8',   // оновлено за рішенням власника 2026-12-09, гілка feature/ppk-employer-tax
  'js/stats.js': '290c08caa8cba8544286c5403d89e554cc810708128492299990f70acfe20bd0',
  'tests/golden.json': '5188b04955cc64a46c3fc4616e97ebd50641a5e2f28af1b7fd85bfe000c109de',   // оновлено за рішенням власника 2026-12-09, гілка feature/ppk-employer-tax
  'tests/reference.mjs': 'cdff6e81bcaeb5654b09967550c22df0af4dabe3e9fb9b00893ab7f45dfb36e6',   // оновлено за рішенням власника 2026-12-09, гілка feature/ppk-employer-tax
};

let failed = 0;
for (const [file, expected] of Object.entries(LOCKED)) {
  const text = readFileSync(root + file, 'utf8').replace(/\r\n/g, '\n');
  const actual = createHash('sha256').update(text, 'utf8').digest('hex');
  if (actual === expected) console.log(`OK   ${file}`);
  else { failed++; console.error(`FAIL ${file}: очікувано ${expected}, отримано ${actual}`); }
}
if (failed) { console.error(`math-lock: змінено заморожених файлів: ${failed}`); process.exit(1); }
console.log('math-lock: OK');
