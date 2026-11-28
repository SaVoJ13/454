/* Перевіряє переклади: однакові ключі в UA/PL і наявність усіх ключів,
   які використовуються в index.html та app.js. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { dict } from '../js/i18n.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const app = readFileSync(join(root, 'js/app.js'), 'utf8');

const uk = new Set(Object.keys(dict.uk)), pl = new Set(Object.keys(dict.pl));
const onlyUk = [...uk].filter(k => !pl.has(k)), onlyPl = [...pl].filter(k => !uk.has(k));
assert.deepEqual(onlyUk, [], `Є в UA, немає в PL: ${onlyUk}`);
assert.deepEqual(onlyPl, [], `Є в PL, немає в UA: ${onlyPl}`);

const used = new Set();
for (const m of html.matchAll(/data-i18n(?:-ph|-aria)?="([^"]+)"/g)) used.add(m[1]);
for (const m of app.matchAll(/dict\[currentLang\]\.(\w+)/g)) used.add(m[1]);
const missing = [...used].filter(k => !uk.has(k));
assert.deepEqual(missing, [], `Ключі без перекладу: ${missing}`);

// 1.24.0: орієнтовність суми — окремий рядок у «Про застосунок», тексти затверджені власником
assert.equal(dict.pl.aboutDisclaimer, 'Wynik ma charakter orientacyjny i nie zastępuje paska wypłaty.');
assert.equal(dict.uk.aboutDisclaimer, 'Результат орієнтовний і не замінює розрахунковий лист.');
const about = html.slice(html.indexOf('data-i18n="secAbout"'), html.indexOf('id="appVersion"'));
assert.ok(about.includes(`data-i18n="aboutDisclaimer">${dict.uk.aboutDisclaimer}<`), 'рядок орієнтовності в «Про застосунок»');
// усі ключі повідомлень копії, які app.js складає з коду помилки, є в обох мовах
for (const error of ['Size', 'Json', 'Format', 'Version', 'Invalid', 'Empty', 'Read', 'Write']) assert.ok(dict.uk[`backupErr${error}`] && dict.pl[`backupErr${error}`], `backupErr${error}`);

console.log(`OK: i18n (${uk.size} ключів, ${used.size} використано)`);
