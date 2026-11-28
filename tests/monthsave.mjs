/* 1.22.0: незбережений місяць підключеного профілю зберігається перед перемиканням (пігулка, «+», видалення); вихід з
   акаунта — лише з мережею й повною копією з сервера; видалення без мережі. app.js на фейковому DOM і фейковому Firebase. */
import assert from 'node:assert/strict';
import { installFakeDom, findAll } from './fake-dom.mjs';
import { fakeCloud } from './fake-cloud.mjs';

const { getEl, fire, fireWindow, store } = installFakeDom();
const fc = fakeCloud({ accounts: { 'a@x.pl': 'u_a', 'b@x.pl': 'u_b', 'c@x.pl': 'u_c', 'a2@x.pl': 'u_a2' } });
for (const id of ['switchAsk', 'switchBackdrop']) getEl(id).classList.add('hidden');   // як у розмітці
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { dict } = await import('../js/i18n.js');

const month = (morning, extra = {}) => ({ baseSalary: '6000', morningShifts: String(morning), scheduleDays: '20', bonusTotalPct: 15, ...extra });
const putCloud = (uid, id, data) => fc.docs.set(`users/${uid}/months/${id}`, data);
const cloudMonth = (uid, id) => fc.docs.get(`users/${uid}/months/${id}`);
// 20 місяців акаунта — більше, ніж тримає локальна копія (12)
const ids = Array.from({ length: 20 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`);
ids.forEach((id, i) => putCloud('u_a', id, month(i + 1)));
putCloud('u_b', '2026-06', month(3));
putCloud('u_a2', '2026-06', month(6));
const settings = { baseSalary: 8100, under26: 'no', ppk: 'no', insurance: 'no', extraDeduction: 0 };
fc.docs.set('users/u_a/profile/userProfile', settings);

const profile = (id, name, uid) => ({ id, name, createdAt: '', ...(uid ? { cloud: { uid, email: `${uid.slice(2)}@x.pl`, appName: `p_${id}` } } : {}) });
store.set('lang', 'uk');
store.set('profiles_v1', JSON.stringify({ active: 'paaaaaa', list: [profile('paaaaaa', 'Анна', 'u_a'), profile('pbbbbbb', 'Богдан', 'u_b'), profile('default', 'Дім')] }));
// 1.23.2: згода на дані про здоров'я вже є в хмарі (tests/consent.mjs)
for (const uid of ['u_a','u_b','u_c','u_a2']) { const p = `users/${uid}/profile/userProfile`; fc.docs.set(p, { ...fc.docs.get(p), healthConsent: { v: '2026-11-28' } }); }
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
const asking = () => !getEl('switchAsk').classList.contains('hidden');
const start = name => pill(name).handlers.click[0]();             // без await: дотик чекає на відповідь у вікні
const answer = async id => { await fire(getEl(id), 'click'); await sleep(80); };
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
fc.mode.setDoc = 'denied'; clearToast(); await open('Богдан');
assert.deepEqual([active(), morning(), toast(), asking()], ['Анна', '13', blocked(dict.uk.errPermission), false], 'помилка доступу — без вибору');
// хмара не відповідає (мережа є) — те саме, що без мережі: вибір; «Залишитись» нічого не змінює
for (const mode of ['fail', 'hang']) {
  fc.mode.setDoc = mode; clearToast(); const tap = start('Богдан'); await sleep(120);
  assert.deepEqual([asking(), toast()], [true, ''], mode);
  await answer('btn-ask-stay'); await tap;
  assert.deepEqual([asking(), active(), morning()], [false, 'Анна', '13'], mode);
}
fc.mode.setDoc = 'ok';
// без мережі: «Залишитись»
await offline(true); before = writes(); clearToast();
let tap = start('Дім'); await sleep(60);
assert.equal(asking(), true); assert.equal(getEl('appMain').inert, true);
await open('Богдан'); assert.equal(active(), 'Анна', 'поки триває вибір, інші перемикання не приймаються');
await answer('btn-ask-stay'); await tap;
assert.deepEqual([asking(), getEl('appMain').inert, active(), morning(), writes()], [false, false, 'Анна', '13', before]);
// «Назад», Esc і затемнення = «Залишитись»; зміни лишаються незбереженими — питаємо знову
tap = start('Дім'); await sleep(40); assert.equal(window.salaryBack(), true); await tap;
assert.deepEqual([asking(), active()], [false, 'Анна']);
tap = start('Дім'); await sleep(40); await answer('switchBackdrop'); await tap;
assert.deepEqual([asking(), active()], [false, 'Анна']);
// «Перемкнути без збереження»: перемкнуто, нічого не записано, незбережене втрачено
tap = start('Дім'); await sleep(40); await answer('btn-ask-leave'); await tap;
assert.deepEqual([asking(), active(), writes()], [false, 'Дім', before]);
await offline(false); await open('Анна'); await select('2026-06');
assert.deepEqual([morning(), cloudMonth('u_a', '2026-06').morningShifts, writes()], ['12', '12', before], 'у хмарі й на екрані — старе значення');
// «+» без мережі: «Залишитись» — форма не відкривається; «Перемкнути» — відкривається, під час створення вдруге не питаємо
await type('morningShifts', '13'); await offline(true);
tap = fire(getEl('btn-profile-add'), 'click'); await sleep(40); await answer('btn-ask-stay'); await tap;
assert.equal(getEl('btn-profile-add').attrs['aria-pressed'], 'false', '«+» не відкрився');
tap = fire(getEl('btn-profile-add'), 'click'); await sleep(40); await answer('btn-ask-leave'); await tap;
assert.equal(getEl('btn-profile-add').attrs['aria-pressed'], 'true');
await click('btn-profile-cancel');                                  // передумали: зміни й далі незбережені
tap = start('Дім'); await sleep(40); assert.equal(asking(), true, 'після «Скасувати» питаємо знову'); await answer('btn-ask-stay'); await tap;
tap = fire(getEl('btn-profile-add'), 'click'); await sleep(40); await answer('btn-ask-leave'); await tap;
getEl('profileName').value = 'Офлайн'; await click('btn-save-profile');
assert.deepEqual([asking(), active(), writes()], [false, 'Офлайн', before]);
await offline(false); await open('Анна'); await select('2026-06'); await type('morningShifts', '13');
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
  assert.equal(toast(), dict.uk.errCloudSilent, mode);
  assert.ok(state().list[0].cloud && fc.auth('p_paaaaaa').currentUser, `${mode}: акаунт лишився`);
  fc.mode.server = 'ok'; window.salaryBack(); await click('btn-cloud');
}
// на телефоні скінчилось місце → виходу немає
const realSet = localStorage.setItem;
localStorage.setItem = (k, v) => { if (k.startsWith('prof_paaaaaa__guest_month_2026-03')) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); realSet(k, v); };
clearToast(); await click('btn-logout'); localStorage.setItem = realSet;
const localKeysAfterQuota = localKeys();                          // те, що встигло записатися до переповнення
assert.equal(toast(), `${dict.uk.toastLogoutErr}: ${dict.uk.errStorage}`); assert.ok(state().list[0].cloud);
// незбережений місяць: спершу «Зберегти місяць»; не вдалось — виходу немає, причина
window.salaryBack(); await select('2026-04'); await type('morningShifts', '27');
for (const [mode, reason] of [['denied', dict.uk.errPermission], ['fail', dict.uk.errNetwork], ['hang', dict.uk.errNetwork]]) {
  await click('btn-cloud'); fc.mode.setDoc = mode; clearToast(); await click('btn-logout'); await sleep(120);
  assert.equal(toast(), dict.uk.toastLogoutBlocked.replace('{reason}', reason), mode);
  assert.deepEqual([asking(), !!state().list[0].cloud, !!fc.auth('p_paaaaaa').currentUser, morning()], [false, true, true, '27'], mode);
  assert.deepEqual(localKeys(), localKeysAfterQuota, `${mode}: копіювання не починалось`);
  window.salaryBack(); fc.mode.setDoc = 'ok';
}
await click('btn-cloud'); await click('btn-sync-down');           // відновлюємо стан «синхронізовано», щоб кнопка була активна…
await type('morningShifts', '27'); window.salaryBack(); await click('btn-cloud');   // …і знову є незбережена зміна
before = writes();
// успішний вихід: спершу запис місяця, потім копія всіх 20 місяців і налаштувань
await click('btn-logout');
assert.equal(writes(), before + 1); assert.equal(cloudMonth('u_a', '2026-04').morningShifts, '27', 'незбережений місяць записано перед виходом');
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
getEl('healthConsent').attrs['aria-checked'] = 'true';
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
for (const k of ['toastLogoutBlocked', 'errCloudSilent', 'askUnsaved', 'askStay', 'askLeave', 'toastMonthSaved', 'toastSwitchBlocked', 'toastDeleteBlocked', 'logoutNeedNet', 'logoutNeedLogin', 'errStorage']) assert.ok(dict.uk[k] && dict.pl[k] && dict.uk[k] !== dict.pl[k], k);
assert.deepEqual([dict.uk.toastMonthSaved, dict.pl.toastMonthSaved], ['Місяць збережено', 'Miesiąc zapisany']);
assert.equal(dict.uk.logoutNeedNet, 'Для виходу потрібен інтернет, щоб скопіювати всі дані на телефон.');
assert.equal(dict.pl.logoutNeedNet, 'Do wylogowania potrzebny jest internet, aby skopiować wszystkie dane na telefon.');

assert.deepEqual([dict.uk.askUnsaved, dict.uk.askStay, dict.uk.askLeave, dict.uk.errCloudSilent], ["Не збережено: немає зв'язку", 'Залишитись', 'Перемкнути без збереження', 'Хмара не відповідає, спробуй пізніше']);
assert.deepEqual([dict.pl.askUnsaved, dict.pl.askStay, dict.pl.askLeave, dict.pl.errCloudSilent], ['Nie zapisano: brak połączenia', 'Zostań', 'Przełącz bez zapisu', 'Chmura nie odpowiada, spróbuj później']);

// ---------- 1. Сервер не відповідає під час підключення: у хмару нічого, локальні дані без змін ----------
await open('Дім'); await select('2026-06'); await type('morningShifts', '9');
const snapshot = () => JSON.stringify([...store].filter(([k]) => /^(prof_|guest_month_|user_profile_guest|profiles_v1|cloud_month_|user_profile_)/.test(k)).sort());
const dom = () => state().list.find(p => p.name === 'Дім');
const signInHome = async email => {
  getEl('email').value = email; getEl('password').value = 'secret-1';
  getEl('healthConsent').attrs['aria-checked'] = 'true';
  await getEl('loginForm').handlers.submit[0]({ preventDefault() {} }); await sleep(120);
};
// акаунт u_c порожній, акаунт u_a має місяці; getDocs без сервера віддав би порожній кеш
for (const [email, serverMode] of [['c@x.pl', 'fail'], ['c@x.pl', 'hang'], ['a2@x.pl', 'fail']]) {
  await click('btn-cloud');
  const local = snapshot(), cloud = JSON.stringify([...fc.docs]), n = writes();
  fc.mode.server = serverMode; fc.mode.getDocs = 'empty'; clearToast();
  await signInHome(email); await sleep(80);
  assert.equal(toast(), dict.uk.errCloudSilent, `${email} ${serverMode}`);
  assert.deepEqual([writes(), JSON.stringify([...fc.docs]), snapshot(), dom().cloud, fc.auth('p_default').currentUser], [n, cloud, local, undefined, null], `${email} ${serverMode}: нічого не змінено`);
  fc.mode.server = 'ok'; fc.mode.getDocs = 'ok'; window.salaryBack(); await sleep(40);
}
// вибір «додати / лише хмарні»: сервер перестав відповідати, поки вибирали
putCloud('u_c', '2026-05', month(2));
for (const button of ['btn-merge-add', 'btn-merge-cloud']) {
  await click('btn-cloud'); await signInHome('c@x.pl');
  assert.equal(hidden('merge-container'), false, 'вибір показано');
  const local = snapshot(), cloud = JSON.stringify([...fc.docs]), n = writes();
  fc.mode.server = 'fail'; fc.mode.getDocs = 'empty'; clearToast(); await click(button);
  assert.equal(toast(), dict.uk.errCloudSilent, button);
  assert.deepEqual([writes(), JSON.stringify([...fc.docs]), snapshot(), dom().cloud, fc.auth('p_default').currentUser], [n, cloud, local, undefined, null], `${button}: нічого не змінено`);
  fc.mode.server = 'ok'; fc.mode.getDocs = 'ok'; window.salaryBack(); await sleep(40);
}
// місяць з'явився в акаунті, поки вибирали, — «додати» його не перезаписує
await click('btn-cloud'); await signInHome('c@x.pl'); putCloud('u_c', '2026-06', month(25)); await click('btn-merge-add');
assert.deepEqual([dom().cloud.uid, cloudMonth('u_c', '2026-06').morningShifts, cloudMonth('u_c', '2026-05').morningShifts], ['u_c', '25', '2']);

process.stdout.write('OK: збереження перед перемиканням і вихід (пігулка, «+», видалення; помилка — без перемикання, без зв’язку — «Залишитись» / «Перемкнути без збереження»; вихід зберігає місяць і копіює все з сервера; сервер мовчить — жодного запису)\n');
process.exit(0);
