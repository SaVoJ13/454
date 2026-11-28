/* Автокопія Android: статична перевірка AndroidManifest і правил. Дані профілів (localStorage WebView) копіюються; сеанс
   входу Firebase (IndexedDB), кеші й Service Worker — ні, однаково для копії в хмару Google, перенесення на новий телефон і
   Android 11 та нижче. Саму автокопію тест не запускає (її запускає система).
   У копії сайту 454 папки android/ немає — там перевіряти нічого. */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = 'android/app/src/main';
if (!existsSync(join(root, 'build-www.mjs'))) {
  console.log('OK: правила автокопії — пропущено (копія сайту без android/)');
  process.exit(0);
}
const read = p => readFileSync(join(root, p), 'utf8').replace(/<!--[\s\S]*?-->/g, '');

const manifest = read(`${main}/AndroidManifest.xml`);
const application = manifest.match(/<application\b[^>]*>/)[0];
for (const attr of ['android:allowBackup="true"', 'android:dataExtractionRules="@xml/data_extraction_rules"', 'android:fullBackupContent="@xml/backup_rules"']) {
  assert.ok(application.includes(attr), `AndroidManifest: немає ${attr}`);
}
assert.deepEqual([...manifest.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map(m => m[1]), ['android.permission.INTERNET'], 'нових дозволів немає');
assert.ok(!application.includes('backupAgent'), 'власного агента копіювання, що обійшов би правила, немає');

const rulesOf = xml => [...xml.matchAll(/<(include|exclude)\b([^>]*?)\/>/g)].map(m => ({
  kind: m[1], domain: (m[2].match(/domain="([^"]*)"/) || [])[1], path: (m[2].match(/path="([^"]*)"/) || [])[1]
}));
const MUST_EXCLUDE = ['app_webview/Default/IndexedDB', 'app_webview/Default/Service Worker', 'app_webview/Default/Cache', 'app_webview/Default/Code Cache', 'app_webview/Default/Shared Dictionary'];
const DATA = 'app_webview/Default/Local Storage';
function check(xml, label) {
  const rules = rulesOf(xml);
  // будь-яке <include> змінило б зміст копії (і могло б знову додати IndexedDB), тому їх немає взагалі
  assert.deepEqual(rules.filter(r => r.kind === 'include'), [], `${label}: include-правил не має бути`);
  const excluded = rules.filter(r => r.domain === 'root').map(r => r.path);
  for (const path of MUST_EXCLUDE) assert.ok(excluded.includes(path), `${label}: немає exclude ${path}`);
  // дані профілів не виключені ні прямо, ні батьківською папкою
  for (const path of excluded) assert.ok(path !== '.' && !`${DATA}/`.startsWith(`${path}/`), `${label}: виключено дані профілів (${path})`);
  assert.ok(rules.every(r => ['root', 'sharedpref', 'database'].includes(r.domain)), `${label}: невідомий domain`);
  return rules.map(r => `${r.domain}:${r.path}`);
}

const legacy = read(`${main}/res/xml/backup_rules.xml`);
assert.match(legacy, /<full-backup-content>[\s\S]*<\/full-backup-content>/);
const base = check(legacy, 'backup_rules.xml');
const modern = read(`${main}/res/xml/data_extraction_rules.xml`);
const sections = ['cloud-backup', 'device-transfer'].map(tag => {
  const found = modern.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  assert.ok(found, `data_extraction_rules.xml без <${tag}>`);
  return check(found[1], tag);
});
for (const list of sections) assert.deepEqual(list, base, 'правила однакові для хмари, перенесення й Android 11 і нижче');

console.log(`OK: правила автокопії (allowBackup, ${base.length} винятків: сеанс IndexedDB, кеші, Service Worker; дані профілів копіюються)`);
