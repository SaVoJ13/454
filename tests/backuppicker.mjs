/* 1.25.0: вибір файла копії без обмеження типу (перевіряється лише вміст) і «Зберегти на телефон» (js/nativefile.js,
   плагін SalarySaveFile). app.js на фейковому DOM і фейкових плагінах. Системні вікна «Зберегти як…» і вибору файла
   перевіряє лише телефон. */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { installFakeDom } from './fake-dom.mjs';
import { parseBackup, isBackupFileName, MAX_BYTES } from '../js/backup.js';
import { canSaveToPhone, saveTextFile } from '../js/nativefile.js';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const html = read('index.html');

// ---------- 1. Розмітка ----------
const input = html.match(/<input[^>]*id="backupFile"[^>]*>/)[0];
assert.match(input, /type="file"/);
assert.ok(!/\saccept=/.test(input) || /\saccept="\*\/\*"/.test(input), `поле не обмежує тип: ${input}`);
assert.ok(!/\scapture/.test(input));
assert.match(html, /id="btn-backup-restore"[^\n]*\n<p class="card-sub backup-hint" data-i18n="backupRestoreHint">/, 'підказка біля кнопки відновлення');
const saveStep = html.slice(html.indexOf('id="backupSave"'), html.indexOf('id="btn-backup-restore"'));
for (const id of ['backupWarning', 'btn-backup-phone', 'btn-backup-do']) assert.ok(saveStep.includes(id), id);
assert.ok(saveStep.indexOf('backupWarning') < saveStep.indexOf('btn-backup-phone'), 'спершу попередження');
const app = read('js/app.js');
const reader = app.slice(app.indexOf('async function readBackupFile'), app.indexOf('async function applyBackup'));
assert.ok(reader.length > 200 && !/file\.(type|name)|isBackupFileName/.test(reader), 'імпорт не дивиться на ім\'я й тип');

// ---------- 2. Обгортка saveTextFile ----------
const calls = [];
let reply = { saved: true };
const saver = { save: async o => { calls.push(o); if (reply instanceof Error) throw reply; return reply; } };
for (const [title, cap] of [
  ['сайт', undefined],
  ['Capacitor у браузері', { isNativePlatform: () => false, Plugins: { SalarySaveFile: saver } }],
  ['застосунок без плагіна', { isNativePlatform: () => true, Plugins: {} }]
]) {
  globalThis.Capacitor = cap;
  assert.equal(canSaveToPhone(), false, title);
  assert.equal(await saveTextFile('a.json', '{}'), 'error', title);
}
assert.equal(calls.length, 0, 'поза застосунком нативних викликів немає');
globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { SalarySaveFile: saver } };
assert.equal(canSaveToPhone(), true);
for (const [answer, expected] of [[{ saved: true }, 'saved'], [{ cancelled: true }, 'cancelled'], [{}, 'error'], [undefined, 'error'], [new Error('write_failed'), 'error']]) {
  reply = answer; assert.equal(await saveTextFile('a.json', '{"ą":"ї"}'), expected);
}
assert.deepEqual(calls[0], { name: 'a.json', text: '{"ą":"ї"}' });
delete globalThis.Capacitor;

// ---------- 3. app.js ----------
const numberIds = [...html.matchAll(/<input type="number"[^>]*? id="(\w+)"/g)].map(m => m[1]);
const { getEl, fire, store } = installFakeDom({ groups: { 'input[type=number]': numberIds } });
numberIds.forEach(getEl);
store.set('lang', 'uk');
store.set('guest_month_2026-05', JSON.stringify({ baseSalary: '6000', morningShifts: '3', scheduleDays: '20' }));
globalThis.__salaryTest = { cloudLoader: async () => null, now: new Date(2026, 5, 15, 12).getTime() };
globalThis.APP_VERSION = '1.25.0';
console.warn = () => {};
const downloads = [];
URL.createObjectURL = () => 'blob:test';
URL.revokeObjectURL = () => {};
const plainElement = document.createElement;
document.createElement = tag => {
  const el = plainElement(tag);
  if (tag === 'a') { el.click = () => downloads.push(el.getAttribute('download')); el.remove = () => {}; }
  return el;
};
getEl('backupFile').click = () => {};
const { dict } = await import('../js/i18n.js');
await import('../js/app.js');
await sleep(100);

const hidden = id => getEl(id).classList.contains('hidden');
const click = async id => { await fire(getEl(id), 'click'); await sleep(40); };
const message = () => getEl('backupMessage').textContent;
const dump = () => JSON.stringify([...store].sort(([a], [b]) => a.localeCompare(b)));
const label = () => getEl('btn-backup-do').textContent;

// 3a. Веб: однієї кнопки «Зберегти на телефон» немає, друга — звичайне завантаження
calls.length = 0;
globalThis.Capacitor = { isNativePlatform: () => false, Plugins: { SalarySaveFile: saver } };
await click('btn-backup-save');
assert.equal(hidden('btn-backup-phone'), true); assert.equal(label(), dict.uk.btnBackupFile);
assert.equal(getEl('btn-backup-do').classList.contains('primary'), true);
await click('btn-backup-do');
assert.deepEqual([downloads.length, calls.length], [1, 0]);

// 3b. Android: обидві кнопки
const shared = [];
globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {
  SalarySaveFile: saver,
  Filesystem: { writeFile: async o => { shared.push('write'); return { uri: `file:///cache/${o.path}` }; }, readdir: async () => ({ files: [] }), deleteFile: async () => {} },
  Share: { share: async () => { shared.push('share'); } }
} };
await click('btn-backup-save');
assert.equal(hidden('backupSave'), false); assert.equal(hidden('btn-backup-phone'), false); assert.equal(hidden('btn-backup-do'), false);
assert.equal(label(), dict.uk.btnBackupShare);
assert.equal(getEl('btn-backup-do').classList.contains('primary'), false, 'головна — «Зберегти на телефон»');
window.setLang('pl'); assert.equal(label(), dict.pl.btnBackupShare); window.setLang('uk'); await sleep(40);

reply = { saved: true };
let was = dump();
await click('btn-backup-phone');
assert.equal(calls.length, 1); assert.ok(isBackupFileName(calls[0].name)); assert.match(calls[0].name, /^prognoza-kopia-\d{4}-\d{2}-\d{2}\.json$/);
assert.ok(parseBackup(calls[0].text).ok);
assert.equal(message(), dict.uk.backupSaved); assert.equal(getEl('backupMessage').classList.contains('error'), false);
assert.equal(hidden('backupSave'), true); assert.deepEqual([shared.length, downloads.length], [0, 1], 'без «Поділитися» й завантаження');
assert.equal(dump(), was);
const exported = calls[0].text;

reply = { cancelled: true };
await click('btn-backup-save'); await click('btn-backup-phone');
assert.equal(hidden('backupMessage'), true, 'скасування — без повідомлень'); assert.equal(hidden('backupSave'), true);
for (const bad of [new Error('write_failed'), {}]) {
  reply = bad; await click('btn-backup-save'); await click('btn-backup-phone');
  assert.equal(message(), dict.uk.backupPhoneErr); assert.equal(getEl('backupMessage').classList.contains('error'), true);
}
const before = calls.length;
await click('btn-backup-save'); await click('btn-backup-do');
assert.deepEqual([calls.length, shared], [before, ['write', 'share']], '«Поділитися» — як раніше');

// ---------- 4. Імпорт: лише вміст ----------
const upload = async file => {
  await click('btn-backup-restore');
  getEl('backupFile').files = [file];
  await fire(getEl('backupFile'), 'change'); await sleep(60);
};
was = dump();
for (const name of ['копія', 'copy.txt', 'x.bin', 'prognoza-kopia-2026-11-28.json', 'prognoza-kopia (1)']) {
  for (const type of ['text/plain', 'application/octet-stream', '', 'application/json']) {
    await upload(new File([exported], name, { type }));
    assert.equal(hidden('backupPreview'), false, `${name} ${type}`);
    assert.equal(hidden('backupMessage'), true);
    await click('btn-backup-cancel');
  }
}
assert.equal(dump(), was);
// перегляд → «Спершу зберегти копію» → на телефон → знову перегляд
reply = { saved: true };
await upload(new File([exported], 'копія')); await click('backupReplace'); await click('btn-backup-apply'); await click('btn-backup-first'); await click('btn-backup-phone');
assert.equal(hidden('backupPreview'), false); assert.equal(message(), dict.uk.backupSaved); assert.equal(dump(), was);
await click('btn-backup-cancel');
await upload(new File([exported], 'x.bin', { type: 'application/octet-stream' })); await click('btn-backup-apply');
assert.equal(message(), dict.uk.backupAdded.replace('{n}', 1), 'імпорт файла з чужим іменем і типом');

was = dump();
for (const [title, file, key] of [
  ['довільний текст', new File(['список покупок'], 'prognoza-kopia-2026-11-28.json', { type: 'application/json' }), 'backupErrJson'],
  ['чужий JSON', new File(['{"a":1}'], 'a.json'), 'backupErrFormat'],
  ['двійковий', new File([new Uint8Array([0x50, 0x4b, 3, 4, 0, 255])], 'x.bin'), 'backupErrJson'],
  ['порожній', new File([], 'prognoza-kopia-2026-11-28.json'), 'backupErrJson'],
  ['завеликий', new File([' '.repeat(MAX_BYTES + 1)], 'big.txt', { type: 'text/plain' }), 'backupErrSize'],
  ['не читається', { size: 10, text: async () => { throw new Error('read'); } }, 'backupErrRead']
]) {
  await upload(file);
  assert.equal(hidden('backupMessage'), false, title); assert.equal(message(), dict.uk[key], title);
  assert.equal(getEl('backupMessage').classList.contains('error'), true, title);
  assert.equal(hidden('backupPreview'), true, title);
  await click('btn-backup-apply'); assert.equal(dump(), was, title);
}

// ---------- 5. Тексти й нативна частина (статично) ----------
for (const key of ['btnBackupPhone', 'btnBackupShare', 'backupRestoreHint', 'backupSaved', 'backupPhoneErr']) assert.ok(dict.uk[key] && dict.pl[key], key);
assert.equal(dict.uk.backupRestoreHint, 'Виберіть файл prognoza-kopia-….json');
assert.equal(dict.pl.backupRestoreHint, 'Wybierz plik prognoza-kopia-….json');
if (existsSync(new URL('../android', import.meta.url))) {          // у копії сайту Android-частини немає
  const dir = 'android/app/src/main';
  const java = read(`${dir}/java/com/savoj/salary/SaveFilePlugin.java`);
  assert.match(java, /@CapacitorPlugin\(name = "SalarySaveFile"\)/);
  for (const part of ['ACTION_CREATE_DOCUMENT', 'CATEGORY_OPENABLE', 'setType("application/json")', 'EXTRA_TITLE', 'openOutputStream(uri, "wt")', 'StandardCharsets.UTF_8', 'getData().remove("text")']) assert.ok(java.includes(part), part);
  assert.ok(!/Log\.|Logger/.test(java), 'вміст файла в журнал не пишеться');
  assert.match(read(`${dir}/java/com/savoj/salary/MainActivity.java`), /registerPlugin\(SaveFilePlugin\.class\);[\s\S]*super\.onCreate/);
  assert.deepEqual([...read(`${dir}/AndroidManifest.xml`).matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map(m => m[1]), ['android.permission.INTERNET']);
}

console.log('OK: файл копії будь-якого типу (перевірка лише вмісту) і «Зберегти на телефон» (збережено / скасовано / помилка, веб без нативних викликів)');
process.exit(0);
