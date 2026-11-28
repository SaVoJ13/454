/* 1.22.0: незбережений місяць підключеного профілю зберігається перед перемиканням (пігулка, «+», видалення); вихід з
   акаунта — лише з мережею й повною копією з сервера; видалення без мережі. app.js на фейковому DOM і фейковому Firebase. */
import assert from 'node:assert/strict';
import { installFakeDom, findAll } from './fake-dom.mjs';
import { fakeCloud } from './fake-cloud.mjs';

const { getEl, fire, fireWindow, store } = installFakeDom();
const fc = fakeCloud({ accounts: { 'a@x.pl': 'u_a', 'b@x.pl': 'u_b' } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { dict } = await import('../js/i18n.js');

const month = (morning, extra = {}) => ({ baseSalary: '6000', morningShifts: String(morning), scheduleDays: '20', bonusTotalPct: 15, ...extra });
const putCloud = (uid, id, data) => fc.docs.set(`users/${uid}/months/${id}`, data);
const cloudMonth = (uid, id) => fc.docs.get(`users/${uid}/months/${id}`);
// 20 місяців акаунта — більше, ніж тримає локальна копія (12)
const ids = Array.from({ length: 20 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`);
ids.forEach((id, i) => putCloud('u_a', id, month(i + 1)));
putCloud('u_b', '2026-06', month(3));
const settings = { baseSalary: 8100, under26: 'no', ppk: 'no', insurance: 'no', extraDeduction: 0 };
fc.docs.set('users/u_a/profile/userProfile', settings);

const profile = (id, name, uid) => ({ id, name, createdAt: '', ...(uid ? { cloud: { uid, email: `${uid.slice(2)}@x.pl`, appName: `p_${id}` } } : {}) });
store.set('lang', 'uk');
store.set('profiles_v1', JSON.stringify({ active: 'paaaaaa', list: [profile('paaaaaa', 'Анна', 'u_a'), profile('pbbbbbb', 'Богдан', 'u_b'), profile('default', 'Дім')] }));
fc.auth('p_paaaaaa').currentUser = { uid: 'u_a', email: 'a@x.pl' };
fc.auth('p_pbbbbbb').currentUser = { uid: 'u_b', email: 'b@x.pl' };
globalThis.__salaryTest = { cloudLoader: async () => fc.stub, saveTimeoutMs: 60, now: new Date(2026, 5, 15, 12).getTime() };
console.warn = () => {};
await import('../js/app.js');
await sleep(100);

const body = getEl('app-body');
const hidden = id => getEl(id).classList.contains('hidden');
const click = async id => { await fire(getEl(id), 'click'); await sleep(60); };
const state = () => JSON.parse(store.get('profiles_v1'));
const active = () => state().list.find(p => p.id === state().active).name;
const pills = () => getEl('profileList').children;
const pill = name => pills().find(b => findAll(b, n => n.className === 'prof-name')[0].textContent === name);
const open = async name => { await pill(name).handlers.click[0](); await sleep(80); };
const select = async id => { getEl('monthSelect').value = id; await fire(body, 'change', getEl('monthSelect')); await sleep(60); };
const type = async (id, value) => { getEl(id).value = value; await fire(body, 'input', getEl(id)); await sleep(20); };
const morning = () => getEl('morningShifts').value;
const toast = () => getEl('toast').innerText;
const clearToast = () => { getEl('toast').innerText = ''; };
const writes = () => fc.calls.setDoc.length;
const offline = async on => { navigator.onLine = !on; await fireWindow(on ? 'offline' : 'online'); await sleep(60); };
const blocked = reason => dict.uk.toastSwitchBlocked.replace('{reason}', reason);

// ---------- А. Збереження перед перемиканням ----------
await select('2026-06'); assert.equal(morning(), '18');
// без змін — нічого не пишеться
let before = writes();
await open('Богдан'); await open('Анна'); await select('2026-06');
assert.equal(writes(), before, 'без змін перемикання нічого не пише');
// зміни → пігулка: місяць записано в акаунт, повідомлення, перемкнуто
await type('morningShifts', '11'); clearToast();
await open('Богдан');
assert.equal(active(), 'Богдан'); assert.equal(cloudMonth('u_a', '2026-06').morningShifts, '11'); assert.equal(writes(), before + 1);
assert.equal(toast(), dict.uk.toastMonthSaved);
assert.equal(JSON.parse(store.get('cloud_month_u_a_2026-06')).data.morningShifts, '11', 'копія місяця — як після кнопки');
assert.equal(cloudMonth('u_b', '2026-06').morningShifts, '3', 'в інший акаунт нічого не потрапило');
// уже збережене кнопкою вдруге не пишеться
await open('Анна'); await select('2026-06'); await type('morningShifts', '12'); await click('btn-sync-up-calc');
before = writes(); await open('Богдан'); assert.equal(writes(), before, 'після кнопки незбережених змін немає');
// повзунок нічної зміни і зміна select — теж зміни
await open('Анна'); await select('2026-06'); await click('nightCarryIn'); before = writes(); await open('Богдан');
assert.deepEqual([writes(), cloudMonth('u_a', '2026-06').nightCarryIn], [before + 1, true]);
await open('Анна'); await select('2026-06'); getEl('bonusTotalPctSelect').value = '10'; await fire(body, 'change', getEl('bonusTotalPctSelect'));
await open('Богдан'); assert.equal(cloudMonth('u_a', '2026-06').bonusTotalPct, 10);
// інший місяць відкидає незбережене (як і раніше)
await open('Анна'); await select('2026-06'); await type('morningShifts', '99'); await select('2026-05');
before = writes(); await open('Богдан'); assert.equal(writes(), before); assert.equal(cloudMonth('u_a', '2026-06').morningShifts, '12');

// помилка запису: профіль не перемикається, причина показана, введене лишається
await open('Анна'); await select('2026-06'); await type('morningShifts', '13');
for (const [mode, reason] of [['fail', dict.uk.errNetwork], ['hang', dict.uk.errNetwork]]) {
  fc.mode.setDoc = mode; clearToast(); await open('Богдан'); await sleep(80);
  assert.deepEqual([active(), morning(), toast()], ['Анна', '13', blocked(reason)], mode);
}
fc.mode.setDoc = 'ok';
// без мережі — теж не перемикається (рішення власника), нічого не пишеться; «+» так само
await offline(true); before = writes(); clearToast();
await open('Дім'); assert.deepEqual([active(), toast(), writes()], ['Анна', blocked(dict.uk.errNetwork), before]);
clearToast(); await click('btn-profile-add');
assert.deepEqual([getEl('btn-profile-add').attrs['aria-pressed'], toast()], ['false', blocked(dict.uk.errNetwork)], '«+» не відкрився');
await offline(false);
// «+» з мережею: спершу збереження, потім форма
clearToast(); await click('btn-profile-add');
assert.deepEqual([getEl('btn-profile-add').attrs['aria-pressed'], toast(), cloudMonth('u_a', '2026-06').morningShifts], ['true', dict.uk.toastMonthSaved, '13']);
// місяць змінили, поки форма відкрита → зберігається перед створенням
await type('morningShifts', '14'); getEl('profileName').value = 'Новий'; await click('btn-save-profile');
assert.deepEqual([active(), cloudMonth('u_a', '2026-06').morningShifts], ['Новий', '14']);
// локальний профіль: як раніше — зберігається одразу, перемикання без запитів
await select('2026-06'); await type('morningShifts', '4'); before = writes(); clearToast(); await offline(true);
await open('Дім'); assert.deepEqual([active(), writes(), toast()], ['Дім', before, '']);
await offline(false);

// ---------- Б. Вихід лише з мережею й повною копією ----------
await open('Анна'); await select('2026-06'); await click('btn-cloud');
const logoutState = () => [getEl('btn-logout').disabled, hidden('logoutOfflineHint'), hidden('logoutNote')];
assert.deepEqual(logoutState(), [false, true, false]);
await offline(true);
assert.deepEqual(logoutState(), [true, false, true], 'без мережі кнопка неактивна, під нею пояснення');
await click('btn-logout'); assert.ok(state().list[0].cloud, 'без мережі виходу немає');
await offline(false); assert.deepEqual(logoutState(), [false, true, false]);
// хмара не відповідає: помилка збереження → неактивна; відкрита знову панель перевіряє сервер
window.salaryBack(); await type('morningShifts', '15'); fc.mode.setDoc = 'fail'; fc.mode.server = 'fail'; await click('btn-sync-up-calc'); fc.mode.setDoc = 'ok';
await click('btn-cloud'); assert.deepEqual(logoutState(), [true, false, true], 'хмара не відповідає');
window.salaryBack(); fc.mode.server = 'ok'; await click('btn-cloud');
assert.deepEqual(logoutState(), [false, true, false], 'хмара відповіла — кнопка знову активна');
await click('btn-sync-up-calc');

// копіювання не вдалось (сервер не відповідає, хоча кеш SDK відповів би) → виходу немає, помилка з причиною
const localKeys = () => [...store.keys()].filter(k => k.startsWith('prof_paaaaaa__')).sort();
assert.deepEqual(localKeys(), []);
for (const mode of ['fail', 'hang']) {
  fc.mode.server = mode; clearToast(); await click('btn-logout'); await sleep(80);
  assert.equal(toast(), `${dict.uk.toastLogoutErr}: ${dict.uk.errNetwork}`, mode);
  assert.ok(state().list[0].cloud && fc.auth('p_paaaaaa').currentUser, `${mode}: акаунт лишився`);
  fc.mode.server = 'ok'; window.salaryBack(); await click('btn-cloud');
}
// на телефоні скінчилось місце → виходу немає
const realSet = localStorage.setItem;
localStorage.setItem = (k, v) => { if (k.startsWith('prof_paaaaaa__guest_month_2026-03')) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); realSet(k, v); };
clearToast(); await click('btn-logout'); localStorage.setItem = realSet;
assert.equal(toast(), `${dict.uk.toastLogoutErr}: ${dict.uk.errStorage}`); assert.ok(state().list[0].cloud);
// успішний вихід: усі 20 місяців і налаштування
await click('btn-logout');
assert.equal(state().list[0].cloud, undefined); assert.equal(fc.auth('p_paaaaaa').currentUser, null);
for (const id of ids) assert.equal(JSON.parse(store.get(`prof_paaaaaa__guest_month_${id}`)).morningShifts, cloudMonth('u_a', id).morningShifts, id);
assert.equal(localKeys().filter(k => k.includes('guest_month_')).length, 20, 'усі місяці, не лише 12');
assert.equal(JSON.parse(store.get('prof_paaaaaa__user_profile_guest')).baseSalary, 8100);
window.salaryBack();

// сеанс завершено: кнопка «Вийти» пояснює, що треба увійти; видалити профіль можна
await open('Богдан'); await select('2026-06');
fc.auth('p_pbbbbbb').currentUser = null; await fc.emit('p_pbbbbbb'); await sleep(60);
await click('btn-cloud'); assert.deepEqual([hidden('btn-detach'), getEl('btn-detach').disabled], [false, false]);
clearToast(); await click('btn-detach');
assert.equal(toast(), `${dict.uk.toastLogoutErr}: ${dict.uk.logoutNeedLogin}`); assert.ok(state().list.find(p => p.name === 'Богдан').cloud);
await offline(true); assert.deepEqual([getEl('btn-detach').disabled, hidden('detachOfflineHint')], [true, false]); await offline(false);
window.salaryBack();
// повторний вхід → вихід працює
await click('btn-cloud'); getEl('email').value = 'b@x.pl'; getEl('password').value = 'secret-1';
await getEl('loginForm').handlers.submit[0]({ preventDefault() {} }); await sleep(80);
assert.equal(getEl('btn-logout').disabled, false); window.salaryBack();

// ---------- видалення ----------
// з мережею й незбереженими змінами: спершу збереження; помилка — профіль не видаляється
await select('2026-06'); await type('morningShifts', '7'); fc.mode.setDoc = 'fail';
await click('btn-profile-delete'); clearToast(); await click('btn-profile-delete-yes'); fc.mode.setDoc = 'ok';
assert.ok(state().list.some(p => p.name === 'Богдан'));
assert.equal(toast(), dict.uk.toastDeleteBlocked.replace('{reason}', dict.uk.errNetwork));
// без мережі: дозволено, з тим самим текстом підтвердження; хмара не змінюється
await offline(true); await click('btn-profile-delete');
assert.equal(getEl('profileDeleteText').innerText, dict.uk.profileDeleteCloudConfirm.replace('{name}', 'Богдан').replace('{email}', 'b@x.pl'));
const cloudBefore = JSON.stringify([...fc.docs]); before = writes();
await click('btn-profile-delete-yes');
assert.ok(!state().list.some(p => p.name === 'Богдан'), 'без мережі профіль видалено');
assert.equal(fc.auth('p_pbbbbbb').currentUser, null);
assert.ok(![...store.keys()].some(k => k.startsWith('prof_pbbbbbb__') || k.startsWith('cloud_month_u_b_') || k === 'user_profile_u_b'));
assert.deepEqual([JSON.stringify([...fc.docs]), writes()], [cloudBefore, before], 'дані в хмарі не чіпаються');
await offline(false);

// переклади
for (const k of ['toastMonthSaved', 'toastSwitchBlocked', 'toastDeleteBlocked', 'logoutNeedNet', 'logoutNeedLogin', 'errStorage']) assert.ok(dict.uk[k] && dict.pl[k] && dict.uk[k] !== dict.pl[k], k);
assert.deepEqual([dict.uk.toastMonthSaved, dict.pl.toastMonthSaved], ['Місяць збережено', 'Miesiąc zapisany']);
assert.equal(dict.uk.logoutNeedNet, 'Для виходу потрібен інтернет, щоб скопіювати всі дані на телефон.');
assert.equal(dict.pl.logoutNeedNet, 'Do wylogowania potrzebny jest internet, aby skopiować wszystkie dane na telefon.');

process.stdout.write('OK: збереження перед перемиканням і вихід (пігулка, «+», видалення; помилка чи без мережі — без перемикання; вихід лише з мережею, усі місяці з сервера; видалення без мережі)\n');
process.exit(0);
