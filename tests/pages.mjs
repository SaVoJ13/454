/* privacy.html і delete-account.html (вимоги Google Play): обидві мови, без inline-коду й зовнішніх ресурсів, email і
   розробник, посилання із застосунку, перенесення на сайт і в www/, вибір мови js/pages.js. */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(root, p), 'utf8');
const PAGES = ['privacy.html', 'delete-account.html'];
const SITE = 'https://savoj13.github.io/454/';
const EMAIL = 'appvsdeveloper@gmail.com';
const DEVELOPER = 'Volodymyr Saveliev';
const DATE = '2026-11-28';

for (const page of PAGES) {
  assert.ok(existsSync(join(root, page)), `немає ${page}`);
  const html = read(page);
  // обидві мови, польська за замовчуванням, перемикач — звичайні якорі
  assert.match(html, /<html lang="pl">/);
  const parts = Object.fromEntries([...html.matchAll(/<article id="(pl|uk)" lang="\1" data-title="[^"]+">([\s\S]*?)<\/article>/g)].map(m => [m[1], m[2]]));
  assert.deepEqual(Object.keys(parts), ['pl', 'uk'], `${page}: обидві мовні версії`);
  for (const lang of ['pl', 'uk']) assert.ok(html.includes(`<a href="#${lang}" data-set-lang="${lang}"`), `${page}: перемикач ${lang}`);
  for (const [lang, text] of Object.entries(parts)) {
    for (const need of [EMAIL, DEVELOPER, DATE, 'Firebase', 'Android']) assert.ok(text.includes(need), `${page} (${lang}) без: ${need}`);
  }
  assert.ok(!/[іїєґ]/i.test(parts.pl.replace(/«[^»]*»|„[^”]*”|<strong class="developer">[^<]*<\/strong>/g, '')), `${page}: у польському тексті українські літери поза назвами`);
  // CSP, без inline-коду й зовнішніх ресурсів
  const csp = (html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/) || [])[1] || '';
  for (const need of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "form-action 'none'"]) assert.ok(csp.includes(need), `${page}: CSP без ${need}`);
  assert.ok(!/unsafe|http|\*/.test(csp), `${page}: зайвий дозвіл у CSP`);
  assert.ok(!/\son[a-z]+\s*=|\sstyle\s*=|<style[\s>]/i.test(html), `${page}: inline-код чи стиль`);
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) assert.ok(/\bsrc="js\/[\w-]+\.js"/.test(m[1]) && !m[2].trim(), `${page}: лише власні скрипти без вмісту`);
  assert.ok(!/<(img|iframe|video|audio|source|object|embed|form)\b|@import/i.test(html), `${page}: зайві ресурси`);
  for (const m of html.matchAll(/<(link|script)\b[^>]*?\b(?:href|src)="([^"]+)"/gi)) assert.ok(!/^(https?:)?\/\//.test(m[2]) && existsSync(join(root, m[2])), `${page}: ресурс ${m[2]}`);
  // внутрішні посилання ведуть на наявні сторінки
  for (const m of html.matchAll(/<a\b[^>]*href="([\w-]+\.html)(#\w+)?"/g)) assert.ok(PAGES.includes(m[1]), `${page}: посилання ${m[1]}`);
}
const css = read('css/pages.css');
assert.ok(/prefers-color-scheme:\s*dark/.test(css) && !/@import|url\(/.test(css), 'темна тема за системою, без зовнішніх ресурсів');
// кольори ті самі, що в застосунку
const app = read('css/styles.css');
for (const name of ['--bg', '--surface', '--text-main', '--text-muted', '--primary']) {
  const values = s => [...s.matchAll(new RegExp(`${name}:(#[0-9a-f]+)`, 'g'))].slice(0, 2).map(m => m[1]);
  assert.deepEqual(values(css), values(app), `колір ${name}`);
}

// зміст: способи видалення, строк, тема листа; політика
const del = read('delete-account.html');
for (const need of [SITE, '30 dni', '30 днів', 'Usunięcie konta / Видалення акаунта', 'Usuń konto i dane w chmurze', 'Видалити акаунт і дані в хмарі', 'Firebase Authentication']) assert.ok(del.includes(need), `delete-account.html без: ${need}`);
const priv = read('privacy.html');
for (const need of ['art. 6 ust. 1 lit. b', 'Cloud Firestore', 'https://policies.google.com/privacy', 'https://firebase.google.com/support/privacy', 'PUODO', 'L4', '16 roku życia', '16 років', 'href="delete-account.html#pl"', 'href="delete-account.html#uk"']) assert.ok(priv.includes(need), `privacy.html без: ${need}`);

// 1.23.1: розташування даних, явна згода на дані про здоров'я, листування; заповнювачів не лишилось
for (const need of ['eur3', 'art. 9 ust. 2 lit. a', 'art. 6 ust. 1 lit. c i f', 'standardowych klauzul umownych', 'стандартних договірних умов', 'Jak wycofać zgodę', 'Як відкликати згоду', 'do 1 roku', 'до 1 року', 'w ciągu 30 dni', 'протягом 30 днів'])
  assert.ok(priv.includes(need), `privacy.html без: ${need}`);
for (const page of PAGES) assert.ok(!/РОЗРОБНИКА/.test(read(page)), `${page}: лишився заповнювач імені`);

// 1.23.2: відкликання згоди — окрема дія; вихід з акаунта згоду не відкликає
for (const need of ['„Wycofaj zgodę na dane o zdrowiu”', "«Відкликати згоду на дані про здоров'я»", 'nie wycofuje zgody', 'згоду не відкликає'])
  assert.ok(priv.includes(need), `privacy.html без: ${need}`);

// 1.24.0: файл копії й автокопія Android — в обох мовах
for (const need of ['nie jest on zaszyfrowany', 'він не зашифрований', 'kopia zapasowa Androida', 'автокопія Android', 'nie trafia zalogowanie do konta', 'не потрапляє вхід в акаунт', 'nie mamy do niej dostępu', 'не маємо до неї доступу', 'nie są wysyłane do nas', 'нам не надсилаються'])
  assert.ok(priv.includes(need), `privacy.html без: ${need}`);

// 1.25.1 (release-prep): чинний пакет; про резервне копіювання Android — один раз у кожній мові
assert.equal(priv.split('(com.savoj.salaryFG)').length - 1, 2); assert.ok(!priv.includes('com.savoj.salary)'));
for (const once of ['Jeśli w telefonie włączona jest kopia zapasowa Androida', 'Якщо на телефоні увімкнено резервне копіювання Android']) assert.equal(priv.split(once).length - 1, 1, once);
assert.ok(!/<li>[^<]*(kopia zapasowa Androida|резервне копіювання Android)/.test(priv), 'дубля в переліку немає');

// посилання «написати листа» підставляє саме ту тему, що названа в тексті
assert.deepEqual([...del.matchAll(/[?]subject=([^"]+)/g)].map(m => decodeURIComponent(m[1])), Array(2).fill('Usunięcie konta / Видалення акаунта'));

// посилання із застосунку: «Параметри», панель хмари без входу й крок видалення
const index = read('index.html');
const between = (from, to) => index.slice(index.indexOf(`id="${from}"`), index.indexOf(`id="${to}"`));
const anchor = (html, id, page, key) => assert.ok(html.includes(`id="${id}" href="${SITE}${page}" target="_blank" rel="noopener" data-i18n="${key}"`), `#${id} → ${page}`);
const settings = between('viewSettings', 'viewStats');
anchor(settings, 'linkPrivacy', 'privacy.html', 'linkPrivacy');
anchor(settings, 'linkDeleteAccount', 'delete-account.html', 'linkDeleteAccount');
assert.ok(settings.includes('data-i18n="secAbout"') && settings.includes('id="appVersion"'), '«Про застосунок» і версія');
const auth = between('auth-container', 'merge-container');
anchor(auth, 'linkConsent', 'privacy.html', 'consentLink');
assert.ok(auth.indexOf('linkConsent') > auth.indexOf('id="btn-register"'), 'згода — під кнопкою входу / реєстрації');
anchor(between('sync-container', 'delete-container'), 'linkDeleteHow', 'delete-account.html', 'deleteHowElse');
assert.ok(index.slice(index.indexOf('id="delete-container"'), index.indexOf('<script')).includes(`href="${SITE}delete-account.html"`));
for (const m of index.matchAll(/href="(https?:[^"]+)"/g)) assert.ok(PAGES.some(p => m[1] === SITE + p), `index.html: сторонній URL ${m[1]}`);

// сайт, www/ і прекеш
const sw = read('sw.js');
for (const f of [...PAGES, 'css/pages.css', 'js/pages.js']) assert.ok(sw.includes(`'./${f}'`), `sw.js CORE без ${f}`);
// sync-site.mjs і build-www.mjs є лише в salary-android (у копії сайту 454 їх немає)
if (existsSync(join(root, 'sync-site.mjs'))) {
  const sync = read('sync-site.mjs'), www = read('build-www.mjs');
  const files = sync.match(/const FILES = \[([^\]]*)\]/)[1];
  for (const page of PAGES) {
    assert.ok(files.includes(`'${page}'`), `sync-site.mjs не копіює ${page}`);
    assert.ok(www.includes(`'${page}'`), `build-www.mjs не копіює ${page}`);
  }
  assert.ok(/const DIRS = \['js', 'css', 'tests'\]/.test(sync), 'css/pages.css і js/pages.js їдуть із дзеркалом js/ і css/');
}

// js/pages.js: мова з якоря або браузера
const code = read('js/pages.js');
const run = (language, hash = '') => {
  const attrs = {}, doc = { documentElement: { lang: '', setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: k => attrs[k] }, title: '',
    getElementById: id => ({ getAttribute: () => `title-${id}` }), querySelectorAll: () => [], addEventListener() {} };
  vm.runInNewContext(code, { document: doc, navigator: { language }, location: { hash }, window: { addEventListener() {} }, history: {} });
  assert.equal(doc.title, `title-${attrs['data-lang']}`);
  return attrs['data-lang'];
};
assert.deepEqual(['uk-UA', 'ru-RU', 'uk', 'pl-PL', 'en-US', 'de', ''].map(l => run(l)), ['uk', 'uk', 'uk', 'pl', 'pl', 'pl', 'pl']);
assert.deepEqual([run('uk', '#pl'), run('pl', '#uk'), run('uk', '#other')], ['pl', 'uk', 'uk']);

console.log(`OK: сторінки політики й видалення (UA/PL, без inline і зовнішніх ресурсів, посилання із застосунку, сайт і www)`);
