/* Назва застосунку: «Prognoza wynagrodzenia» (основна) / «Прогноз зарплати» (українською); старої назви не лишилось. */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(root, p), 'utf8');
const PL = 'Prognoza wynagrodzenia';
const UK = 'Прогноз зарплати';
const OLD = /калькулятор|kalkulator/i;
const noOld = p => assert.ok(!OLD.test(read(p)), `${p}: лишилась стара назва`);

const { dict } = await import('../js/i18n.js');
assert.deepEqual([dict.pl.appTitle, dict.pl.title], [PL, PL]);
assert.deepEqual([dict.uk.appTitle, dict.uk.title], [UK, UK]);
noOld('js/i18n.js');

noOld('index.html');
const html = read('index.html');
assert.ok(html.includes(`<title>${PL}</title>`), 'index.html: <title>');
assert.ok(html.includes(`<h1 data-i18n="title">${UK}</h1>`), 'index.html: заголовок');

noOld('manifest.json');
const manifest = JSON.parse(read('manifest.json'));
assert.deepEqual([manifest.name, manifest.short_name], [PL, 'Prognoza']);

for (const page of ['privacy.html', 'delete-account.html']) {
  noOld(page);
  const text = read(page);
  for (const [lang, name] of [['pl', PL], ['uk', UK]]) {
    assert.match(text, new RegExp(`<article id="${lang}" lang="${lang}" data-title="[^"]+ — ${name}">`), `${page} (${lang}): data-title`);
  }
  assert.ok(text.includes(`„${PL}” («${UK}»)`), `${page}: назва в польському тексті`);
  assert.ok(text.includes(`«${UK}» («${PL}»)`), `${page}: назва в українському тексті`);
}

// Android-частини є лише в salary-android: у копію сайту 454 вони не переносяться
const android = existsSync(join(root, 'build-www.mjs'));
if (android) {
  const strings = 'android/app/src/main/res/values/strings.xml';
  noOld(strings);
  for (const key of ['app_name', 'title_activity_main']) assert.ok(read(strings).includes(`<string name="${key}">${PL}</string>`), `strings.xml: ${key}`);
  noOld('capacitor.config.json');
  assert.equal(JSON.parse(read('capacitor.config.json')).appName, PL);
}

console.log(`OK: назва «${PL}» / «${UK}»${android ? ' (разом з Android)' : ''}`);
