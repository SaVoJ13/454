/* 1.23.2: відкликання згоди на дані про здоров'я. Копія на телефон → поля L4 і донорства прибираються з усіх місяців у
   хмарі → згода видаляється → профіль локальний. Помилка до виходу — профіль підключений, нічого не втрачено.
   app.js на фейковому DOM і фейковому Firebase. */
import assert from 'node:assert/strict';
import { installFakeDom, findAll } from './fake-dom.mjs';
import { fakeCloud } from './fake-cloud.mjs';
import { inputsFromSaved, yearToDate } from '../js/pit.js';
import { collectPeriodStats } from '../js/stats.js';
import { buildVacationEntry } from '../js/calc.js';

const HEALTH = ['l4Days', 'l4MissedShifts', 'bloodDonationDays', 'bloodBonus'];
const given = { v: '2026-11-28', at: '2026-11-28T10:00:00.000Z' };
const settings = { baseSalary: 8100, under26: 'no', ppk: 'no', insurance: 'no', extraDeduction: 0 };
const month = (morning, extra = {}) => ({ baseSalary: '6000', morningShifts: String(morning), scheduleDays: '20', bonusTotalPct: 15, ...extra });
const health = { l4Days: '3', l4MissedShifts: '2', bloodDonationDays: '1', bloodBonus: '250.00' };
const without = d => Object.fromEntries(Object.entries(d).filter(([k]) => !HEALTH.includes(k)));

// ---------- математика: місяць без цих полів рахується так само, як із порожніми чи нульовими ----------
const now = new Date(2026, 5, 15, 12);
for (const base of [month(10, health), month(0, health), { baseSalary: '6000', morningShifts: '8', bonusPctSelect: '10', presencePctSelect: '0', ...health }, { baseSalary: '6000', morningShifts: '8', ...health }]) {
  const result = d => {
    const records = { '2026-03': d, '2026-04': month(12), '2026-05': d };
    return JSON.stringify([inputsFromSaved(d, '2026-05', settings), buildVacationEntry('2026-05', d, 6000), yearToDate(records, '2026-06', settings), collectPeriodStats(records, { mode: '6', years: [] }, settings, { now })]);
  };
  const absent = result(without(base));
  for (const empty of ['', '0', 0]) assert.equal(absent, result({ ...base, ...Object.fromEntries(HEALTH.map(f => [f, empty])) }), `без полів ≠ «${empty}»`);
  assert.notEqual(absent, result(base), 'перевірка чутлива: з полями розрахунок інший');
}

// ---------- застосунок ----------
const { getEl, fire, fireWindow, store } = installFakeDom();
const fc = fakeCloud({ accounts: { 'a@x.pl': 'u_a' } });
for (const id of ['switchAsk', 'switchBackdrop', 'cloudSheet']) getEl(id).classList.add('hidden');   // як у розмітці
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { dict } = await import('../js/i18n.js');

const monthPath = id => `users/u_a/months/${id}`;
const profilePath = 'users/u_a/profile/userProfile';
// 15 місяців: більше, ніж тримає локальна копія; в одному полів про здоров'я немає
const ids = Array.from({ length: 15 }, (_, i) => `${2025 + Math.floor((i + 3) / 12)}-${String((i + 3) % 12 + 1).padStart(2, '0')}`);
const original = Object.fromEntries(ids.map((id, i) => [id, i === 0 ? month(1) : month(i + 1, { ...health, updatedAt: '2026-01-01T00:00:00.000Z' })]));
for (const [id, d] of Object.entries(original)) fc.docs.set(monthPath(id), { ...d });
fc.docs.set(profilePath, { ...settings, healthConsent: given });
store.set('lang', 'uk');
store.set('profiles_v1', JSON.stringify({ active: 'paaaaaa', list: [{ id: 'paaaaaa', name: 'Анна', createdAt: '', cloud: { uid: 'u_a', email: 'a@x.pl', appName: 'p_paaaaaa' } }, { id: 'default', name: 'Дім', createdAt: '' }] }));
fc.auth('p_paaaaaa').currentUser = { uid: 'u_a', email: 'a@x.pl' };
globalThis.__salaryTest = { cloudLoader: async () => fc.stub, saveTimeoutMs: 60, now: now.getTime() };
console.warn = () => {};
await import('../js/app.js');
await sleep(150);

const body = getEl('app-body');
const hidden = id => getEl(id).classList.contains('hidden');
const click = async id => { await fire(getEl(id), 'click'); await sleep(120); };
const entry = () => JSON.parse(store.get('profiles_v1')).list.find(p => p.name === 'Анна');
const select = async id => { getEl('monthSelect').value = id; await fire(body, 'change', getEl('monthSelect')); await sleep(60); };
const type = async (id, value) => { getEl(id).value = value; await fire(body, 'input', getEl(id)); await sleep(20); };
const toast = () => getEl('toast').innerText;
const error = () => (hidden('revokeError') ? '' : getEl('revokeError').innerText);
const offline = async on => { navigator.onLine = !on; await fireWindow(on ? 'offline' : 'online'); await sleep(100); };
const view = () => ['auth', 'sync', 'merge', 'delete', 'consent', 'revoke'].filter(v => !hidden(`${v}-container`) && !hidden('cloudSheet')).join();
const writes = () => fc.calls.setDoc.length;
const cloudSnapshot = () => JSON.stringify([...fc.docs]);
const phone = id => JSON.parse(store.get(`prof_paaaaaa__guest_month_${id}`));
// 2026-06 відкритий на екрані: «Сер. за 1 дн.» (bloodBonus) у ньому застосунок перераховує сам, як і під час звичайного збереження
let edited = false;                                  // 2026-06 згодом змінюється в полях
const phoneKeeps = msg => { for (const id of ids.slice(1)) for (const f of HEALTH) if (!(id === '2026-06' && (f === 'bloodBonus' || edited))) assert.equal(phone(id)[f], health[f], `${msg}: ${id}.${f}`); };

await select('2026-06');
await click('btn-cloud'); assert.equal(view(), 'sync');
await click('btn-revoke');
assert.equal(view(), 'revoke'); assert.equal(getEl('cloudSheet').attrs['aria-labelledby'], 'revokeTitle');
assert.equal(writes(), 0, 'відкриття кроку нічого не робить');
await click('btn-revoke-cancel'); assert.equal(view(), 'sync');

// ---------- без мережі ----------
await click('btn-revoke');
const before = cloudSnapshot();
await offline(true);
assert.deepEqual([getEl('btn-revoke-yes').disabled, hidden('revokeOfflineHint')], [true, false], 'без мережі неактивно, є пояснення');
await click('btn-revoke-yes');
assert.deepEqual([writes(), cloudSnapshot() === before, !!entry().cloud], [0, true, true]);
await offline(false);
assert.deepEqual([getEl('btn-revoke-yes').disabled, hidden('revokeOfflineHint')], [false, true]);

// ---------- помилка копіювання й помилка видалення полів ----------
fc.mode.server = 'fail'; await click('btn-revoke-yes');
assert.deepEqual([error(), writes(), cloudSnapshot() === before, !!entry().cloud], [dict.uk.revokeFailed.replace('{reason}', dict.uk.errCloudSilent), 0, true, true]);
fc.mode.server = 'ok';
for (const [mode, reason] of [['denied', dict.uk.errPermission], ['hang', dict.uk.errCloudSilent]]) {
  fc.mode.setDoc = mode; await click('btn-revoke-yes'); await sleep(80);
  assert.equal(error(), dict.uk.revokePartial.replace('{reason}', reason), mode);
  assert.deepEqual([cloudSnapshot() === before, !!entry().cloud, fc.calls.signOut.length, view()], [true, true, 0, 'revoke'], `${mode}: профіль підключений`);
  phoneKeeps(mode);
}
fc.mode.setDoc = 'ok';

// ---------- обрив посеред видалення ----------
const realSet = fc.docs.set.bind(fc.docs);
let done = 0;
fc.docs.set = (path, value) => { const r = realSet(path, value); if (path.includes('/months/') && ++done === 4) fc.mode.setDoc = 'fail'; return r; };
await click('btn-revoke-yes');
fc.docs.set = realSet; fc.mode.setDoc = 'ok';
assert.equal(ids.filter(id => !('l4Days' in fc.docs.get(monthPath(id)))).length, 5, '4 видалені + 1 без полів від початку');
assert.deepEqual([!!entry().cloud, !!fc.docs.get(profilePath).healthConsent, fc.calls.signOut.length], [true, true, 0], 'поля не всі видалені — з акаунта не виходимо');
phoneKeeps('після обриву');
// доки відкликання не завершене, у хмару нічого не пишеться — інакше видалене повернулося б
await click('btn-revoke-cancel'); assert.equal(view(), 'consent');
await click('btn-cloud-close'); await select('2026-06'); await type('morningShifts', '19'); let count = writes();
await click('btn-sync-up-calc');
assert.deepEqual([writes(), toast(), view()], [count, dict.uk.toastSaveNoConsent, 'consent']);

// ---------- повтор: успіх; незбережений місяць — лише на телефон ----------
await click('btn-consent-revoke'); assert.equal(view(), 'revoke');
count = writes();
await click('btn-revoke-yes'); await sleep(150);
for (const id of ids) {
  const doc = fc.docs.get(monthPath(id));
  assert.deepEqual(HEALTH.filter(f => f in doc), [], `${id}: у хмарі немає полів про здоров'я`);
  assert.deepEqual(doc, without(original[id]), `${id}: решта полів не змінена`);
}
assert.deepEqual(fc.docs.get(profilePath), settings, 'згоду видалено, налаштування лишились');
assert.ok(!fc.docs.has(monthPath('2026-07')), 'незбережене в хмару не пишеться');
for (const w of fc.calls.setDoc.slice(count)) assert.ok(Object.keys(w.data).every(k => HEALTH.includes(k) || k === 'healthConsent'), `зайвий запис: ${Object.keys(w.data)}`);
assert.deepEqual([!!entry().cloud, fc.users.has('a@x.pl'), fc.auth('p_paaaaaa').currentUser, fc.calls.deleteDoc.length], [false, true, null, 0], 'профіль локальний, акаунт лишився');
phoneKeeps('після відкликання');
assert.equal(phone('2026-06').morningShifts, '19', 'незбережений місяць — у копії на телефоні');
assert.equal(phone('2026-06').l4Days !== undefined, true);
assert.equal(ids.filter(id => store.has(`prof_paaaaaa__guest_month_${id}`)).length, 15);
assert.ok(![...store.keys()].some(k => /health_(consent|revoke)_u_a|cloud_month_u_a|user_profile_u_a/.test(k)), 'копій і позначок акаунта не лишилось');
assert.deepEqual([toast(), view()], [dict.uk.toastRevoked, '']);

// ---------- підключитися знову можна; відкликання з панелі «Потрібна згода» ----------
await click('btn-cloud'); await click('healthConsent'); getEl('email').value = 'a@x.pl'; getEl('password').value = 'secret';
await getEl('loginForm').handlers.submit[0]({ preventDefault() {} }); await sleep(150);
if (view() === 'merge') await click('btn-merge-cloud');
assert.ok(entry().cloud && fc.docs.get(profilePath).healthConsent);
// згоду відкликано на іншому пристрої: копія згоди тут застаріла — запис усе одно не проходить
delete fc.docs.get(profilePath).healthConsent;
assert.ok(store.has('health_consent_u_a'));
if (!hidden('cloudSheet')) await click('btn-cloud-close');
await select('2026-06'); await type('l4Days', '2'); edited = true; count = writes();
await click('btn-sync-up-calc');
assert.deepEqual([writes(), view(), store.has('health_consent_u_a')], [count, 'consent', false]);
fc.docs.set(monthPath('2026-05'), month(5, health));
await click('btn-consent-revoke'); await click('btn-revoke-yes'); await sleep(150);
assert.deepEqual([HEALTH.filter(f => f in fc.docs.get(monthPath('2026-05'))), !!entry().cloud, toast()], [[], false, dict.uk.toastRevoked]);
phoneKeeps('друге відкликання: старі копії на телефоні не обрізані');
assert.equal(phone('2026-06').l4Days, '2', 'введене перед відкликанням — на телефоні');

console.log('OK: відкликання згоди (без мережі неактивно, помилка — профіль підключений і копія повна, поля L4/донорства й згода видалені, профіль локальний; математика без полів як із нулями)');
process.exit(0);
