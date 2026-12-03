/* Резервна копія (js/backup.js, js/nativefile.js, розділ «Параметри» → «Резервна копія»): структура й білий список файла,
   круговий тест із тими самими сумами, режими «додати» й «замінити», відхилення сміття без змін даних, збереження в
   браузері та в застосунку, телефон після відновлення з автокопії (профіль із хмарою без сеансу). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDom } from './fake-dom.mjs';
import { fakeCloud } from './fake-cloud.mjs';
import {
  BACKUP_FORMAT, BACKUP_VERSION, MAX_BYTES, MAX_PROFILES, MAX_KEYS, buildBackup, backupFileName, isBackupFileName, parseBackup,
  backupSummary, importAsNew, importReplace, isBackupKey
} from '../js/backup.js';
import { PROFILES_KEY, DEFAULT_ID, readProfiles, profileStorage, isFirstRun } from '../js/profiles.js';
import { isNativeApp, shareTextFile, cleanSharedFiles } from '../js/nativefile.js';
import { readUserMinWages } from '../js/minwage.js';
import { compute, setUserMinWages } from '../js/calc.js';
import { inputsFromSaved } from '../js/pit.js';
import { readGuestRecords, collectPeriodStats } from '../js/stats.js';

const memStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { map: m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k),
    get length() { return m.size; }, key: i => [...m.keys()][i] ?? null };
};
const snapshot = st => JSON.stringify([...st.map].sort(([a], [b]) => a.localeCompare(b)));
const month = (morning, extra = {}) => JSON.stringify({ baseSalary: '6000', morningShifts: String(morning), scheduleDays: '20', bonusTotalPct: 15, ...extra });
const settings = extra => JSON.stringify({ baseSalary: 6100, under26: 'no', ppk: 'yes', insurance: 'yes', extraDeduction: 36.7, ...extra });
const NOW = new Date(2026, 10, 28, 12);

const SECRETS = ['owner@x.pl', 'u_owner', 'p_default', 'TOKEN-123', 'secret-pass', 'known@x.pl'];
const device = () => ({
  [PROFILES_KEY]: JSON.stringify({ active: DEFAULT_ID, list: [
    { id: DEFAULT_ID, name: 'Володимир', createdAt: '2026-01-01', cloud: { uid: 'u_owner', email: 'owner@x.pl', appName: 'p_default' } },
    { id: 'paaaaaa', name: 'Дружина', createdAt: '2026-02-01' },
    { id: 'pbbbbbb', name: 'Порожній', createdAt: '2026-03-01' }
  ] }),
  'guest_month_2026-09': month(11, { nightShifts: '4', nightCarryOut: true, l4Days: '3', l4MissedShifts: '2' }),
  'guest_month_2026-10': month(12, { nightCarryIn: true, bloodDonationDays: '1', overtimeDays: '1.5' }),
  user_profile_guest: settings(),
  'prof_paaaaaa__guest_month_2026-10': month(7, { baseSalary: '', vacationDays: '2', urlopBonus: '250.00' }),
  'prof_paaaaaa__guest_month_2028-01': month(9),
  prof_paaaaaa__user_profile_guest: settings({ baseSalary: 7000, under26: 'yes', extraDeduction: 0 }),
  user_min_wages: '{"2028":5200}',
  lang: 'uk', theme: 'dark', hint_urlop_seen: '1', known_emails: '["known@x.pl"]',
  'cloud_month_u_owner_2026-11': '{"v":1,"savedAt":"2026-11-01T00:00:00.000Z","data":{"morningShifts":"20","token":"TOKEN-123"}}',
  user_profile_u_owner: settings({ baseSalary: 9000 }), health_consent_u_owner: '{"v":"2026-11-28"}', health_revoke_u_x: '1',
  'firebase:authUser:key:p_default': '{"refreshToken":"TOKEN-123"}', password: 'secret-pass'
});

// ---------- 1. Структура файла й білий список ----------
const source = memStorage(device());
const before = snapshot(source);
const made = buildBackup(source, { appVersion: '1.24.0', now: NOW, autoName: 'Мій профіль' });
assert.equal(snapshot(source), before, 'експорт лише читає');
const file = made.backup;
assert.deepEqual(Object.keys(file), ['format', 'version', 'appVersion', 'createdAt', 'scope', 'profiles']);
assert.deepEqual([file.format, file.version, file.appVersion, file.createdAt, file.scope], [BACKUP_FORMAT, BACKUP_VERSION, '1.24.0', NOW.toISOString(), 'all']);
assert.deepEqual(file.profiles.map(p => Object.keys(p)), [['id', 'name', 'data'], ['id', 'name', 'data']]);
assert.deepEqual(file.profiles.map(p => [p.id, p.name]), [[DEFAULT_ID, 'Володимир'], ['paaaaaa', 'Дружина']]);
assert.deepEqual([made.skipped, made.cloud], [['Порожній'], ['Володимир']]);
assert.deepEqual(Object.keys(file.profiles[0].data), ['guest_month_2026-09', 'guest_month_2026-10', 'user_profile_guest', 'user_min_wages']);
for (const p of file.profiles) for (const [k, v] of Object.entries(p.data)) assert.ok(isBackupKey(k) && typeof v === 'string', k);
const text = JSON.stringify(file);
for (const secret of [...SECRETS, 'cloud', 'uid', 'email', 'appName', 'cloud_month', 'health_', 'known_emails', 'hint_urlop', 'theme']) assert.ok(!text.includes(secret), `у файлі: ${secret}`);
for (const key of ['lang', 'theme', 'known_emails', PROFILES_KEY, 'cloud_month_u_owner_2026-11', 'user_profile_u_owner', 'guest_month_2026-13', 'guest_month_x', 'prof_paaaaaa__user_profile_guest']) assert.ok(!isBackupKey(key), key);
// службові поля в даних профілю прибираються, пошкоджений запис пропускається
{
  const st = memStorage({ [PROFILES_KEY]: JSON.stringify({ active: DEFAULT_ID, list: [{ id: DEFAULT_ID, name: 'A', createdAt: '' }] }),
    'guest_month_2026-01': month(1, { email: 'old@x.pl', password: 'secret-pass', deletePassword: 'x' }), 'guest_month_2026-02': '{зламано', 'guest_month_2026-03': '[1]',
    user_profile_guest: settings({ healthConsent: { v: '1' } }) });
  const data = buildBackup(st, {}).backup.profiles[0].data;
  assert.deepEqual(Object.keys(data), ['guest_month_2026-01', 'user_profile_guest']);
  assert.deepEqual(JSON.parse(data['guest_month_2026-01']), JSON.parse(month(1)));
  assert.ok(!('healthConsent' in JSON.parse(data.user_profile_guest)));
  assert.ok(parseBackup(JSON.stringify(buildBackup(st, {}).backup)).ok);
}
// один профіль; ім'я файла
const one = buildBackup(source, { scope: 'profile', profileId: 'paaaaaa', now: NOW });
assert.deepEqual([one.backup.scope, one.backup.profiles.map(p => p.id), one.cloud], ['profile', ['paaaaaa'], []]);
assert.equal(backupFileName(file, NOW), 'prognoza-kopia-2026-11-28.json');
assert.equal(backupFileName(one.backup, NOW), 'prognoza-kopia-paaaaaa-2026-11-28.json', 'назва без латиниці — id');
assert.equal(backupFileName({ scope: 'profile', profiles: [{ id: 'p1', name: 'Żaneta M. / 2' }] }, NOW), 'prognoza-kopia-zanetam2-2026-11-28.json');
assert.ok(isBackupFileName('prognoza-kopia-2026-11-28.json') && !isBackupFileName('inne.json') && !isBackupFileName(undefined));
const empty = buildBackup(source, { scope: 'profile', profileId: 'pbbbbbb' });
assert.deepEqual([empty.backup.profiles, empty.skipped], [[], ['Порожній']]);
assert.deepEqual(buildBackup(memStorage(), {}).backup.profiles, []);

// ---------- 2. Круговий тест: порожнє сховище → ті самі ключі, значення й суми ----------
const parsed = parseBackup(text);
assert.ok(parsed.ok);
assert.deepEqual(backupSummary(parsed.backup), { profiles: 2, months: 4, names: ['Володимир', 'Дружина'] });
const target = memStorage();
const added = importAsNew(target, parsed.backup, { now: NOW });
assert.equal(added.added, 2);
assert.equal(isFirstRun(target), false);
const newList = readProfiles(target).list;
assert.deepEqual(newList.map(p => p.name), ['Володимир', 'Дружина']);
assert.equal(added.state.active, newList[0].id);
assert.ok(newList.every(p => /^p[a-z0-9]{6}$/.test(p.id) && !['paaaaaa', DEFAULT_ID].includes(p.id) && !p.cloud), 'нові id, без хмари');
const dataOf = (st, id) => {
  const own = profileStorage(st, id);
  return Object.fromEntries(Array.from({ length: own.length }, (_, i) => own.key(i)).sort().map(k => [k, own.getItem(k)]));
};
const sums = (st, id) => {
  setUserMinWages(readUserMinWages(st));
  const records = readGuestRecords(profileStorage(st, id)), profile = JSON.parse(profileStorage(st, id).getItem('user_profile_guest'));
  const months = Object.entries(records).sort().map(([m, d]) => { const r = compute(inputsFromSaved(d, m, profile)); return [m, r.gross, r.net]; });
  const stats = collectPeriodStats(records, { mode: 'years', years: [2026, 2028] }, profile, { now: new Date(2028, 5, 1) });
  return { months, gross: stats.totals.gross, net: stats.totals.net };
};
for (const [i, oldId] of [DEFAULT_ID, 'paaaaaa'].entries()) {
  assert.deepEqual(dataOf(target, newList[i].id), dataOf(source, oldId), `ключі й значення: ${oldId}`);
  const a = sums(source, oldId), b = sums(target, newList[i].id);
  assert.ok(a.months.length === 2 && a.net > 0);
  assert.deepEqual(b, a, `compute() після відновлення: ${oldId}`);
}
// старі записи з nightCarryOut / nightCarryIn (до 1.26.0) імпортуються як є, а поля переходу ігноруються
{
  const data = dataOf(target, newList[0].id), prof = JSON.parse(data.user_profile_guest);
  assert.strictEqual(JSON.parse(data['guest_month_2026-09']).nightCarryOut, true, 'поле не видаляється');
  for (const m of ['2026-09', '2026-10']) {
    const d = JSON.parse(data[`guest_month_${m}`]), { nightCarryOut, nightCarryIn, ...rest } = d;
    assert.deepEqual(compute(inputsFromSaved(d, m, prof)), compute(inputsFromSaved(rest, m, prof)), `${m}: як без переходу`);
  }
}
assert.deepEqual(readUserMinWages(target), { 2028: 5200 });
assert.deepEqual([...target.map.keys()].filter(k => !k.startsWith('prof_')).sort(), [PROFILES_KEY, 'user_min_wages'], 'нічого зайвого');

// ---------- 3. «Додати як нові профілі»: нічого не перезаписує ----------
{
  const st = memStorage({ ...device(), user_min_wages: '{"2028":5000,"2029":5300}' });
  const old = new Map(st.map);
  const withWages = parseBackup(JSON.stringify({ ...file, profiles: file.profiles.map(p => ({ ...p, data: { ...p.data, user_min_wages: '{"2028":5200,"2030":5500}' } })) })).backup;
  const r = importAsNew(st, withWages, { suffix: 'копія', now: NOW });
  for (const [k, v] of old) if (k !== PROFILES_KEY && k !== 'user_min_wages') assert.equal(st.getItem(k), v, `не змінено: ${k}`);
  assert.deepEqual(readProfiles(st).list.map(p => p.name), ['Володимир', 'Дружина', 'Порожній', 'Володимир (копія)', 'Дружина (копія)']);
  assert.deepEqual(readProfiles(st).list.slice(0, 3), JSON.parse(old.get(PROFILES_KEY)).list, 'наявні записи ті самі, зокрема cloud');
  assert.equal(r.state.active, DEFAULT_ID, 'активний профіль лишається');
  assert.deepEqual(readUserMinWages(st), { 2028: 5000, 2029: 5300, 2030: 5500 }, 'телефонна мінімалка має перевагу');
  assert.deepEqual(r.keptWages, ['2028']);
  importAsNew(st, withWages, { suffix: 'копія', now: NOW });
  const names = readProfiles(st).list.map(p => p.name);
  assert.ok(names.includes('Володимир (копія 2)') && new Set(names).size === names.length);
  assert.equal(new Set(readProfiles(st).list.map(p => p.id)).size, 7);
  // id, зайняті «бездомними» ключами, не використовуються
  const orphan = memStorage({ 'prof_paaaaaa__guest_month_2020-01': '{}' });
  let n = 0; const rnd = () => (n++ < 6 ? 0 : 0.04);      // спершу вийшов би paaaaaa
  const got = importAsNew(orphan, one.backup, { random: rnd });
  assert.notEqual(got.state.list.at(-1).id, 'paaaaaa'); assert.equal(orphan.getItem('prof_paaaaaa__guest_month_2020-01'), '{}');
  // довга назва з суфіксом вміщується в 30 символів; однакові назви в одному файлі
  const long = 'я'.repeat(30);
  const twins = parseBackup(JSON.stringify({ ...file, profiles: [{ id: 'a', name: long, data: { user_profile_guest: settings() } }, { id: 'b', name: long, data: { user_profile_guest: settings() } }] })).backup;
  const tw = importAsNew(memStorage(), twins, { suffix: 'kopia' }).state.list.map(p => p.name);
  assert.ok(tw[0] === long && tw[1] !== long && [...tw[1]].length === 30 && tw[1].endsWith(' (kopia)'));
  // автоматична назва лишається автоматичною, якщо вільна
  const auto = parseBackup(JSON.stringify({ ...file, profiles: [{ id: 'a', name: 'Mój profil', data: { user_profile_guest: settings() } }] })).backup;
  assert.equal(importAsNew(memStorage(), auto, {}).state.list[0].autoName, true);
}

// ---------- 4. «Замінити всі дані» ----------
{
  const st = memStorage({ ...device(), 'prof_pzzzzzz__guest_month_2020-01': '{}' });
  const r = importReplace(st, one.backup, { now: NOW });
  const list = readProfiles(st).list;
  assert.deepEqual([r.added, list.length, list[0].name, list[0].cloud, r.state.active], [1, 1, 'Дружина', undefined, list[0].id]);
  assert.deepEqual(dataOf(st, list[0].id), dataOf(source, 'paaaaaa'));
  const keys = [...st.map.keys()].filter(k => !k.startsWith(`prof_${list[0].id}__`)).sort();
  assert.deepEqual(keys, ['firebase:authUser:key:p_default', 'health_consent_u_owner', 'health_revoke_u_x', 'hint_urlop_seen', 'known_emails', 'lang', 'password', PROFILES_KEY, 'theme', 'user_min_wages'].sort(),
    'старі профілі й копії хмари прибрано; чужі ключі, мова, тема й позначки згоди лишились');
  // файл без мінімалки — телефонна прибирається разом з рештою даних
  const noWage = parseBackup(JSON.stringify({ ...file, profiles: [{ id: 'a', name: 'A', data: { user_profile_guest: settings() } }] })).backup;
  importReplace(st, noWage);
  assert.equal(st.getItem('user_min_wages'), null);
}

// ---------- 5. Збій запису: нічого не змінюється ----------
for (const run of [importAsNew, importReplace]) {
  for (const failAt of [1, 3, 5]) {
    const st = memStorage(device());
    const was = snapshot(st), set = st.setItem;
    let writes = 0;
    st.setItem = (k, v) => { if (++writes === failAt) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } set(k, v); };
    assert.throws(() => run(st, parsed.backup, {}), /quota/);
    assert.equal(snapshot(st), was, `${run.name}: збій на записі ${failAt} — стан повернуто`);
  }
}

// ---------- 6. Сміття відхиляється ----------
const good = () => JSON.parse(text);
const reject = (input, error, label) => {
  const r = parseBackup(typeof input === 'string' ? input : JSON.stringify(input));
  assert.equal(r.ok, false, label); assert.equal(r.error, error, label);
};
const change = fn => { const f = good(); fn(f); return f; };
const data0 = f => f.profiles[0].data;
reject('це не JSON', 'json', 'не JSON'); reject('', 'json', 'порожній'); reject('{"format":', 'json', 'обрізаний');
reject('[]', 'format', 'масив'); reject('null', 'format', 'null'); reject({ hello: 1 }, 'format', 'чужий JSON');
reject(change(f => { f.format = 'other'; }), 'format', 'інший format');
reject(change(f => { f.version = 2; }), 'version', 'version 2');
reject(change(f => { f.version = '1'; }), 'version', 'version рядком');
reject(`${text}${' '.repeat(MAX_BYTES)}`, 'size', 'надмірний розмір');
reject(`"${'я'.repeat(MAX_BYTES / 2 + 10)}"`, 'size', 'надмірний у байтах');
for (const bad of ['__proto__', 'constructor', 'prototype']) {
  reject(text.replace('"format"', `"${bad}":{},"format"`), 'invalid', `${bad} угорі`);
  reject(text.replace('"guest_month_2026-09"', `"${bad}":"{}","guest_month_2026-09"`), 'invalid', `${bad} у data`);
  reject(change(f => { data0(f).user_profile_guest = `{"a":{"${bad}":{"x":1}}}`; }), 'invalid', `${bad} усередині значення`);
}
assert.equal({}.x, undefined);
reject(change(f => { data0(f).user_profile_guest = { baseSalary: 1 }; }), 'invalid', 'значення не рядок');
for (const v of [5, null, true, ['{}']]) reject(change(f => { data0(f)['guest_month_2026-09'] = v; }), 'invalid', `значення ${JSON.stringify(v)}`);
for (const v of ['abc', '[1]', '5', '"x"', 'null', JSON.stringify({ a: 'x'.repeat(30000) }), '{"password":"1"}', '{"email":"a@b"}']) reject(change(f => { data0(f)['guest_month_2026-09'] = v; }), 'invalid', `вміст ${v.slice(0, 30)}`);
for (const k of ['lang', 'known_emails', PROFILES_KEY, 'cloud_month_u_2026-01', 'guest_month_2026-00', 'guest_month_2026-1', 'prof_p__guest_month_2026-01']) reject(change(f => { data0(f)[k] = '{}'; }), 'invalid', `чужий ключ ${k}`);
for (const v of ['{"2028":10}', '{"x":5000}', '{"2028":"5000"}']) reject(change(f => { data0(f).user_min_wages = v; }), 'invalid', `мінімалка ${v}`);
reject(change(f => { f.profiles = []; }), 'empty', 'без профілів');
reject(change(f => { f.profiles[1].data = {}; }), 'empty', 'порожній профіль');
reject(change(f => { f.profiles[1].data = { user_min_wages: '{}' }; }), 'empty', 'лише мінімалка');
reject(change(f => { f.profiles[1].id = f.profiles[0].id; }), 'invalid', 'дублікати id');
for (const [field, v] of [['id', ''], ['id', 'P 1'], ['id', 7], ['name', ''], ['name', '   '], ['name', 'x'.repeat(31)], ['name', 5], ['data', []], ['data', 'x']]) reject(change(f => { f.profiles[0][field] = v; }), 'invalid', `${field}=${JSON.stringify(v)}`);
reject(change(f => { f.profiles[0].cloud = { uid: 'u', email: 'e', appName: 'a' }; }), 'invalid', 'cloud у профілі');
reject(change(f => { f.extra = 1; }), 'invalid', 'зайве поле');
reject(change(f => { f.scope = 'x'; }), 'invalid', 'scope');
reject(change(f => { f.scope = 'profile'; }), 'invalid', 'scope profile з двома');
reject(change(f => { delete f.createdAt; }), 'invalid', 'без createdAt');
reject(change(f => { f.profiles = Array.from({ length: MAX_PROFILES + 1 }, (_, i) => ({ id: `p${i}`, name: `n${i}`, data: { user_profile_guest: '{}' } })); }), 'invalid', 'забагато профілів');
reject(change(f => { for (let i = 0; i <= MAX_KEYS; i++) data0(f)[`guest_month_${1000 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`] = '{}'; }), 'invalid', 'забагато ключів');
assert.ok(parseBackup(`﻿${text}`).ok, 'BOM дозволено');

// ---------- 7. Нативна обгортка: у вебі плагіни не чіпаються ----------
const plugins = (log, { share = async () => ({}) } = {}) => ({
  Filesystem: {
    writeFile: async o => { log.push(['write', o]); return { uri: `file:///cache/${o.path}` }; },
    readdir: async o => { log.push(['readdir', o]); return { files: [{ name: 'prognoza-kopia-2026-01-01.json' }, { name: 'WebView' }, { name: 'inne.json' }] }; },
    deleteFile: async o => { log.push(['delete', o]); }
  },
  Share: { share: async o => { log.push(['share', o]); return share(o); } }
});
{
  const log = [];
  for (const cap of [undefined, { isNativePlatform: () => false, Plugins: plugins(log) }]) {
    globalThis.Capacitor = cap;
    assert.equal(isNativeApp(), false);
    assert.equal(await shareTextFile('a.json', '{}'), 'error');
    await cleanSharedFiles(isBackupFileName);
  }
  assert.deepEqual(log, [], 'у вебі нативних викликів немає');
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} };
  assert.equal(await shareTextFile('a.json', '{}'), 'error', 'без плагінів — помилка, а не збій');
  await cleanSharedFiles(isBackupFileName);
  delete globalThis.Capacitor;
}

// ---------- 8. app.js: телефон після відновлення з автокопії (локальне сховище є, сеансів Firebase немає) ----------
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const numberIds = [...html.matchAll(/<input type="number"[^>]*? id="(\w+)"/g)].map(m => m[1]);
const { getEl, fire, store } = installFakeDom({ groups: { 'input[type=number]': numberIds } });
numberIds.forEach(getEl);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { dict } = await import('../js/i18n.js');
const fc = fakeCloud({ accounts: { 'owner@x.pl': 'u_owner', 'wife@x.pl': 'u_wife' } });
const restored = {
  ...device(),
  [PROFILES_KEY]: JSON.stringify({ active: DEFAULT_ID, list: [
    { id: DEFAULT_ID, name: 'Володимир', createdAt: '2026-01-01', cloud: { uid: 'u_owner', email: 'owner@x.pl', appName: 'p_default' } },
    { id: 'paaaaaa', name: 'Дружина', createdAt: '2026-02-01' },
    { id: 'pcccccc', name: 'Син', createdAt: '2026-03-01', cloud: { uid: 'u_wife', email: 'wife@x.pl', appName: 'p_pcccccc' } }
  ] }),
  'cloud_month_u_owner_2026-05': JSON.stringify({ v: 1, savedAt: '2026-05-20T00:00:00.000Z', data: JSON.parse(month(18)) }),
  'cloud_month_u_owner_2026-11': undefined
};
for (const [k, v] of Object.entries(restored)) if (v !== undefined) store.set(k, v);
fc.auth('p_pcccccc').currentUser = { uid: 'u_wife', email: 'wife@x.pl' };        // чинна сесія іншого профілю
fc.docs.set('users/u_wife/profile/userProfile', { baseSalary: 5000, healthConsent: { v: '2026-11-28' } });
globalThis.__salaryTest = { cloudLoader: async () => fc.stub, saveTimeoutMs: 60, now: new Date(2026, 5, 15, 12).getTime() };
globalThis.APP_VERSION = '1.24.0';
console.warn = () => {};
const downloads = [];
let blob = null;
URL.createObjectURL = b => { blob = b; return 'blob:test'; };
URL.revokeObjectURL = () => {};
const plainElement = document.createElement;
document.createElement = tag => {
  const el = plainElement(tag);
  if (tag === 'a') { el.click = () => downloads.push({ name: el.getAttribute('download'), href: el.getAttribute('href') }); el.remove = () => {}; }
  return el;
};
let picked = 0;
getEl('backupFile').click = () => { picked++; };
await import('../js/app.js');
await sleep(120);

const body = getEl('app-body');
const hidden = id => getEl(id).classList.contains('hidden');
const click = async id => { await fire(getEl(id), 'click'); await sleep(60); };
const state = () => JSON.parse(store.get(PROFILES_KEY));
const open = async name => { await getEl('profileList').children.find(b => b.attrs.title === name).handlers.click[0](); await sleep(60); };
const select = async id => { getEl('monthSelect').value = id; await fire(body, 'change', getEl('monthSelect')); await sleep(60); };
const screen = () => ['netResult', 'grossResult', 'infoTotalNetto', 'infoTotalBrutto'].map(id => getEl(id).innerText).join(' | ');
const message = () => getEl('backupMessage').textContent;
const dump = () => JSON.stringify([...store].sort(([a], [b]) => a.localeCompare(b)));
const upload = async (content, size) => {
  await click('btn-backup-restore');
  let read = false;
  getEl('backupFile').files = [{ size: size ?? content.length, text: async () => { read = true; if (content === null) throw new Error('read'); return content; } }];
  await fire(getEl('backupFile'), 'change'); await sleep(40);
  return read;
};

// 8a. Профіль із хмарою без сеансу: «Сеанс завершено», копії місяців видно, у хмару нічого не пишеться
assert.equal(getEl('btn-cloud').attrs['data-state'], 'off');
assert.equal(hidden('auth-container'), false); assert.equal(hidden('btn-detach'), false);
assert.equal(getEl('cloudOutText').textContent, dict.uk.cloudExpired.replace('{email}', 'owner@x.pl').replace('{name}', 'Володимир'));
assert.equal(getEl('email').value, 'owner@x.pl');
await select('2026-05'); assert.equal(getEl('morningShifts').value, '18', 'копія місяця з телефону');
await click('btn-sync-up-calc');
assert.equal(getEl('toast').innerText, dict.uk.cloudExpired.replace('{email}', 'owner@x.pl').replace('{name}', 'Володимир'));
assert.deepEqual([fc.calls.setDoc.length, fc.calls.deleteDoc.length, fc.calls.signIn.length], [0, 0, 0]);
await open('Дружина'); await select('2026-10');
assert.equal(getEl('morningShifts').value, '7', 'локальний профіль доступний');
const shown = screen();
assert.ok(/[1-9]/.test(shown));

// 8b. Збереження: попередження, вибір, хмарна примітка; у браузері — завантаження файла
await click('btn-backup-save');
assert.equal(hidden('backupSave'), false); assert.equal(downloads.length, 0, 'спершу попередження');
assert.equal(getEl('backupScopeState').textContent, dict.uk.backupAll);
assert.equal(getEl('backupCloudNote').textContent, dict.uk.backupCloudNote.replace('{names}', 'Володимир, Син'));
let was = dump();
await click('btn-backup-do');
assert.equal(downloads.length, 1); assert.match(downloads[0].name, /^prognoza-kopia-\d{4}-\d{2}-\d{2}\.json$/); assert.equal(downloads[0].href, 'blob:test');
assert.equal(blob.type, 'application/json');
const exported = await blob.text();
assert.deepEqual(parseBackup(exported).backup.profiles.map(p => p.name), ['Володимир', 'Дружина']);
assert.equal(parseBackup(exported).backup.appVersion, '1.24.0');
assert.ok(SECRETS.every(s => !exported.includes(s)));
assert.ok(message().startsWith(dict.uk.backupDone.replace('{file}', downloads[0].name)) && message().includes('Син'), message());
assert.equal(dump(), was, 'збереження не змінює даних'); assert.equal(hidden('backupSave'), true);
await click('btn-backup-save'); await click('backupOnlyCurrent');
assert.equal(getEl('backupScopeState').textContent, `${dict.uk.backupOne}: Дружина`); assert.equal(hidden('backupCloudNote'), true);
await click('btn-backup-do');
assert.deepEqual(parseBackup(await blob.text()).backup.profiles.map(p => p.name), ['Дружина']);
assert.match(downloads[1].name, /^prognoza-kopia-paaaaaa-/);
await click('btn-backup-save'); await click('btn-backup-save-cancel'); assert.equal(hidden('backupSave'), true);
await click('btn-backup-save'); assert.equal(getEl('backupOnlyCurrent').attrs['aria-checked'], 'false', 'щоразу спочатку «усі»'); await click('btn-backup-save-cancel');

// 8c. Сміттєві файли: повідомлення, жодних змін
was = dump();
for (const [content, key] of [['not json', 'backupErrJson'], ['{"a":1}', 'backupErrFormat'], [exported.replace('"version": 1', '"version": 2'), 'backupErrVersion'],
  [exported.replace('"guest_month_2026-10"', '"lang"'), 'backupErrInvalid'], [JSON.stringify({ ...JSON.parse(exported), profiles: [] }), 'backupErrEmpty'], [null, 'backupErrRead']]) {
  await upload(content, 10);
  assert.equal(message(), dict.uk[key], key); assert.equal(hidden('backupPreview'), true); assert.equal(dump(), was, key);
  assert.equal(getEl('backupMessage').classList.contains('error'), true);
  await click('btn-backup-apply'); assert.equal(dump(), was);
}
assert.equal(await upload('{}', MAX_BYTES + 1), false, 'завеликий файл не читається'); assert.equal(message(), dict.uk.backupErrSize);
assert.ok(picked > 0, 'кнопка відкриває вибір файлу');

// 8d. Попередній перегляд і «Додати як нові профілі»
await upload(exported);
assert.equal(hidden('backupPreview'), false);
assert.equal(getEl('backupSummary').textContent, 'Профілів: 2, місяців: 4');
assert.equal(getEl('backupNames').textContent, dict.uk.backupNames.replace('{names}', 'Володимир, Дружина'));
assert.equal(getEl('backupReplace').attrs['aria-checked'], 'false'); assert.equal(getEl('btn-backup-apply').textContent, dict.uk.btnBackupAdd);
assert.equal(dump(), was, 'перегляд нічого не змінює');
window.setLang('pl'); assert.equal(getEl('backupSummary').textContent, 'Profile: 2, miesiące: 4'); window.setLang('uk');
await sleep(40); was = dump();
await click('btn-backup-cancel'); assert.equal(hidden('backupPreview'), true); await click('btn-backup-apply'); assert.equal(dump(), was);
await upload(exported); await click('btn-backup-apply');
assert.deepEqual(state().list.map(p => p.name), ['Володимир', 'Дружина', 'Син', 'Володимир (копія)', 'Дружина (копія)']);
assert.equal(state().active, 'paaaaaa'); assert.equal(message(), dict.uk.backupAdded.replace('{n}', 2));
assert.equal(getEl('profileList').children.length, 5, 'список перемальовано без перезапуску');
for (const [k, v] of JSON.parse(was)) if (k !== PROFILES_KEY) assert.equal(store.get(k), v, `додавання не змінює: ${k}`);
await open('Дружина (копія)'); await select('2026-10');
assert.equal(screen(), shown, 'ті самі суми на екранах'); assert.equal(getEl('btn-cloud').attrs['data-state'], 'out');

// 8e. «Замінити всі дані»: лише після підтвердження; сесії хмари не чіпаються
await upload(exported); await click('backupReplace');
assert.equal(getEl('btn-backup-apply').textContent, dict.uk.btnBackupReplace);
was = dump();
await click('btn-backup-apply');
assert.equal(hidden('backupConfirm'), false); assert.equal(dump(), was, 'без підтвердження — без змін');
await click('btn-backup-replace-no'); assert.equal(hidden('backupPreview'), false); assert.equal(dump(), was);
await click('btn-backup-apply'); await click('btn-backup-first');
assert.equal(hidden('backupSave'), false); const count = downloads.length; await click('btn-backup-do');
assert.equal(downloads.length, count + 1, 'спершу копія'); assert.equal(hidden('backupPreview'), false, 'і назад до перегляду'); assert.equal(dump(), was);
await click('btn-backup-apply'); await click('btn-backup-replace-yes');
assert.deepEqual(state().list.map(p => [p.name, !!p.cloud]), [['Володимир', false], ['Дружина', false]]);
assert.equal(message(), dict.uk.backupReplaced.replace('{n}', 2));
assert.deepEqual([fc.calls.signOut.length, fc.calls.setDoc.length, fc.calls.deleteDoc.length], [0, 0, 0], 'хмара й сесії без змін');
assert.equal(fc.auth('p_pcccccc').currentUser.uid, 'u_wife');
assert.equal(getEl('profileList').children.length, 2); assert.equal(getEl('btn-cloud').attrs['data-state'], 'out');
assert.ok(![...store.keys()].some(k => k.startsWith('cloud_month_') || k === 'user_profile_u_owner'));
await open('Дружина'); await select('2026-10'); assert.equal(screen(), shown, 'суми після заміни ті самі');

// 8f. Немає чого зберігати
await click('btn-profile-add'); getEl('profileName').value = 'Новий'; await click('btn-save-profile');
const fresh = state().active;
store.delete(`prof_${fresh}__user_profile_guest`);
for (const k of [...store.keys()]) if (k.startsWith(`prof_${fresh}__`)) store.delete(k);
await click('btn-backup-save'); await click('backupOnlyCurrent'); const total = downloads.length; await click('btn-backup-do');
assert.equal(downloads.length, total); assert.ok(message().startsWith(dict.uk.backupNothing));

// 8g. Android-застосунок: кеш + «Поділитися», без <a download>
const log = [];
let shareReply = async () => ({});
globalThis.Capacitor = { isNativePlatform: () => true, Plugins: plugins(log, { share: o => shareReply(o) }) };
await open('Дружина'); await click('btn-backup-save'); await click('btn-backup-do');
assert.equal(downloads.length, total, 'у застосунку без завантаження');
const write = log.find(([n]) => n === 'write')[1];
assert.deepEqual([write.directory, write.encoding], ['CACHE', 'utf8']); assert.ok(isBackupFileName(write.path));
assert.ok(parseBackup(write.data).ok);
assert.deepEqual(log.find(([n]) => n === 'share')[1].files, [`file:///cache/${write.path}`]);
assert.deepEqual(log.filter(([n]) => n === 'delete').map(([, o]) => [o.path, o.directory]), [['prognoza-kopia-2026-01-01.json', 'CACHE']], 'прибрано лише стару копію');
assert.ok(log.findIndex(([n]) => n === 'delete') < log.findIndex(([n]) => n === 'write'));
assert.ok(message().startsWith(dict.uk.backupDone.split('{')[0]));
shareReply = async () => { throw new Error('Share canceled'); };
await click('btn-backup-save'); await click('btn-backup-do');
assert.equal(hidden('backupMessage'), true, 'скасування — без повідомлень');
shareReply = async () => { throw new Error('boom'); };
await click('btn-backup-save'); await click('btn-backup-do'); assert.equal(message(), dict.uk.backupSaveErr);

// нагадувань про копію немає
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const section = app.slice(app.indexOf('/* РЕЗЕРВНА КОПІЯ'), app.indexOf('// Повідомлення про нову версію'));
assert.ok(section.length > 500 && !/setInterval|showToast\(dict\[currentLang\]\.backup(?!Busy)|Notification/.test(section));
assert.ok(!/Plugins\??\.(Filesystem|Share)/.test(app), 'плагіни — лише через js/nativefile.js');

console.log('OK: резервна копія (білий список, круговий тест із тими самими сумами, «додати» / «замінити», сміття без змін, веб і «Поділитися», відновлений телефон без сеансу)');
process.exit(0);
