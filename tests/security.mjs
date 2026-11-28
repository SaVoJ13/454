/* Статичні перевірки безпеки: CSP, відсутність inline-коду, правила Firestore, версія SDK, CI.
   Не замінюють перевірку в браузері та в консолі Firebase (Rules Playground / емулятор). */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(root, p), 'utf8');
const html = read('index.html');

// 1. CSP присутній і без небезпечних дозволів
const csp = (html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/) || [])[1];
assert.ok(csp, 'у index.html немає CSP <meta>');
for (const bad of ["'unsafe-inline'", "'unsafe-eval'", ' * ', 'http:']) assert.ok(!csp.includes(bad), `CSP містить заборонене: ${bad}`);
for (const need of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'none'"]) assert.ok(csp.includes(need), `CSP без: ${need}`);
const directive = name => (csp.split(';').map(d => d.trim().split(/\s+/)).find(d => d[0] === name) || []).slice(1);
assert.deepEqual(directive('script-src'), ["'self'"], 'скрипти — лише власні (Firebase SDK вбудований)');
assert.deepEqual(directive('connect-src'), ["'self'", 'https://*.googleapis.com'], 'з мережею — лише свій сайт і API Firebase');
assert.ok(!csp.includes('gstatic'), 'www.gstatic.com у CSP більше не потрібен');

// 2. Жодного inline-коду в розмітці (інакше CSP вимагатиме 'unsafe-inline')
assert.ok(!/\son[a-z]+\s*=/i.test(html), 'є inline-обробник on*=');
assert.ok(!/\sstyle\s*=/i.test(html), 'є inline style="…"');
assert.ok(!/<style[\s>]/i.test(html), 'є <style>');
for (const m of html.matchAll(/<script\b([^>]*)>/gi)) assert.ok(/\bsrc=/.test(m[1]), 'є inline <script>');

// Вбудований Firebase SDK (vendor-firebase.mjs): вміст закріплений хешами (CRLF→LF). Змінюється лише разом з версією SDK.
const VENDOR = {
  'fb-app.js': '21b3044d504df1c801c8c498958d7bacab43768f116edc4025866a3fc15cf05b',
  'fb-auth.js': '31a8063f5896cb478cb02d8cf7e1524ef3c08e2b1e8505b5acad35888d442eaf',
  'fb-firestore.js': '1219eb19e84c61e8436677a689f1f1df63a8e5cd30b0bbafd6a2730bef4f900c'
};

// 3. У JS немає eval / Function / запису HTML / inline style
const jsFiles = readdirSync(join(root, 'js')).filter(f => f.endsWith('.js'));
for (const f of jsFiles) {
  const src = read(`js/${f}`);
  assert.ok(!/\beval\s*\(|new Function\s*\(|document\.write\s*\(/.test(src), `${f}: eval/Function/document.write`);
  assert.ok(!/setAttribute\(\s*['"]style['"]|\.cssText\s*=/.test(src), `${f}: inline style через JS`);
  for (const m of src.matchAll(/\.(?:innerHTML|outerHTML)\s*=\s*([^;\n]+)/g)) assert.match(m[1].trim(), /^(''|"")$/, `${f}: innerHTML лише для очищення`);
  assert.ok(!/(\bfrom\s*|\bimport\s*\(?\s*)["'`](https?:)?\/\//.test(src), `${f}: імпорт з інтернету (зокрема gstatic)`);
  // Адреси всередині SDK (API Google, посилання з коментарів) закриті хешем нижче: файл — незмінна копія пакета
  if (f in VENDOR) continue;
  // Єдиний виняток у власному коді — ідентифікатор простору імен SVG: це не адреса, її ніхто не завантажує (createElementNS у js/charts.js)
  for (const m of src.matchAll(/https?:\/\/[^\s'"`)]+/g)) assert.equal(m[0], 'http://www.w3.org/2000/svg', `${f}: сторонній URL ${m[0]}`);
}

// 3b. Вбудований SDK: файли ті самі, що в закріпленій версії; firebase.js бере лише їх; одна версія, мажорна ≥ 12
assert.deepEqual(jsFiles.filter(f => f.startsWith('fb-')).sort(), Object.keys(VENDOR).sort(), 'js/fb-*.js — лише відомі файли SDK');
for (const [f, hash] of Object.entries(VENDOR)) {
  assert.equal(createHash('sha256').update(read(`js/${f}`).replace(/\r\n/g, '\n')).digest('hex'), hash, `${f}: вміст відрізняється від пакета firebase`);
}
const specifiers = [...read('js/firebase.js').matchAll(/\bfrom\s*["']([^"']+)["']/g)].map(m => m[1]);
assert.ok(specifiers.length > 0 && specifiers.every(s => s.startsWith('./') && s.slice(2) in VENDOR), `firebase.js імпортує не лише вбудований SDK: ${specifiers}`);
const versions = new Set(Object.keys(VENDOR).flatMap(f => [...read(`js/${f}`).matchAll(/firebasejs\/(\d+\.\d+\.\d+)\//g)].map(m => m[1])));
assert.equal(versions.size, 1, `різні версії SDK: ${[...versions]}`);
assert.ok(parseInt([...versions][0]) >= 12, 'SDK застарів (<12)');
// ліцензії вбудованого коду їдуть разом із ним (на сайт і в APK)
const license = read('js/fb-LICENSE.txt');
for (const need of ['Apache License', 'Version 2.0, January 2004', 'Jake Archibald', 'Closure Library', [...versions][0]]) assert.ok(license.includes(need), `js/fb-LICENSE.txt без: ${need}`);

// 4. Правила Firestore: власник-only, нічого відкритого
const rules = read('firestore.rules');
assert.ok(!/if\s+true/.test(rules.replace(/allow read, write: if false/g, '')), 'у правилах є "if true"');
assert.ok(/match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/.test(rules), 'немає глобальної заборони');
const allows = [...rules.matchAll(/allow [^:]+:\s*if([^;]+);/g)].map(m => m[1]);
for (const a of allows) assert.ok(/isOwner\(uid\)|^\s*false\s*$/.test(a), `allow без перевірки власника: ${a.trim()}`);
assert.equal(JSON.parse(read('firebase.json')).firestore.rules, 'firestore.rules');

// 5. CI з мінімальними правами
assert.match(read('.github/workflows/test.yml'), /permissions:\s*\n\s+contents: read/, 'test.yml без permissions: contents: read');

console.log('OK: безпека (CSP, без inline-коду, без імпортів з інтернету, вбудований SDK ≥ 12 за хешами, правила Firestore, CI permissions)');
