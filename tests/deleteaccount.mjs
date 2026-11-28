/* 1.23.0: видалення акаунта в застосунку. Мережа → пароль → копія на телефон (якщо дані лишаються) → видалення всіх
   місяців і налаштувань у хмарі → видалення акаунта; помилка до початку видалення нічого не змінює.
   app.js на фейковому DOM і фейковому Firebase. */
import assert from 'node:assert/strict';
import { installFakeDom, findAll } from './fake-dom.mjs';
import { fakeCloud } from './fake-cloud.mjs';

const { getEl, fire, fireWindow, store } = installFakeDom();
const fc = fakeCloud({ accounts: { 'a@x.pl': 'u_a', 'b@x.pl': 'u_b', 'c@x.pl': 'u_c' } });
for (const id of ['switchAsk', 'switchBackdrop', 'cloudSheet']) getEl(id).classList.add('hidden');   // як у розмітці
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { dict } = await import('../js/i18n.js');
const PASSWORD = 'secret';

const month = (morning, extra = {}) => ({ baseSalary: '6000', morningShifts: String(morning), scheduleDays: '20', bonusTotalPct: 15, ...extra });
const putCloud = (uid, id, data) => fc.docs.set(`users/${uid}/months/${id}`, data);
const cloudPaths = uid => [...fc.docs.keys()].filter(p => p.startsWith(`users/${uid}/`)).sort();
// 20 місяців — більше, ніж тримає локальна копія (12): копія на телефон має бути повною
const ids = Array.from({ length: 20 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`);
ids.forEach((id, i) => putCloud('u_a', id, month(i + 1)));
const settings = { baseSalary: 8100, under26: 'no', ppk: 'no', insurance: 'no', extraDeduction: 0 };
fc.docs.set('users/u_a/profile/userProfile', settings);
for (const uid of ['u_b', 'u_c']) { putCloud(uid, '2026-06', month(3)); fc.docs.set(`users/${uid}/profile/userProfile`, settings); }

const profile = (id, name, uid) => ({ id, name, createdAt: '', ...(uid ? { cloud: { uid, email: `${uid.slice(2)}@x.pl`, appName: `p_${id}` } } : {}) });
store.set('lang', 'uk');
store.set('profiles_v1', JSON.stringify({ active: 'paaaaaa', list: [profile('paaaaaa', 'Анна', 'u_a'), profile('pbbbbbb', 'Богдан', 'u_b'), profile('pcccccc', 'Віра', 'u_c')] }));
store.set('known_emails', JSON.stringify(['a@x.pl', 'b@x.pl', 'c@x.pl']));
store.set('prof_pbbbbbb__guest_month_2026-01', JSON.stringify(month(1)));
// 1.23.2: згода на дані про здоров'я вже є в хмарі (tests/consent.mjs)
for (const uid of ['u_a','u_b','u_c']) { const p = `users/${uid}/profile/userProfile`; fc.docs.set(p, { ...fc.docs.get(p), healthConsent: { v: '2026-11-28' } }); }
for (const [id, uid] of [['paaaaaa', 'u_a'], ['pbbbbbb', 'u_b'], ['pcccccc', 'u_c']]) fc.auth(`p_${id}`).currentUser = { uid, email: `${uid.slice(2)}@x.pl` };
globalThis.__salaryTest = { cloudLoader: async () => fc.stub, saveTimeoutMs: 60, now: new Date(2026, 5, 15, 12).getTime() };
console.warn = () => {};
await import('../js/app.js');
await sleep(100);

const body = getEl('app-body');
const hidden = id => getEl(id).classList.contains('hidden');
const click = async id => { await fire(getEl(id), 'click'); await sleep(80); };
const state = () => JSON.parse(store.get('profiles_v1'));
const entry = name => state().list.find(p => p.name === name);
const pill = name => getEl('profileList').children.find(b => findAll(b, n => n.className === 'prof-name')[0].textContent === name);
const open = async name => { await pill(name).handlers.click[0](); await sleep(80); };
const select = async id => { getEl('monthSelect').value = id; await fire(body, 'change', getEl('monthSelect')); await sleep(60); };
const type = async (id, value) => { getEl(id).value = value; await fire(body, 'input', getEl(id)); await sleep(20); };
const toast = () => getEl('toast').innerText;
const error = id => (hidden(id) ? '' : getEl(id).innerText);
const offline = async on => { navigator.onLine = !on; await fireWindow(on ? 'offline' : 'online'); await sleep(60); };
const localData = prefix => JSON.stringify([...store].filter(([k]) => k.startsWith(prefix) || k === 'profiles_v1').sort());
const failed = reason => dict.uk.deleteFailed.replace('{reason}', reason);
const partial = reason => dict.uk.deletePartial.replace('{reason}', reason);
const openStep = async () => { await click('btn-cloud'); await click('btn-delete-account'); };
const confirm = async (password = PASSWORD) => { getEl('deletePassword').value = password; await fire(getEl('btn-delete-forever'), 'click'); await sleep(200); };
const deletions = () => fc.calls.deleteDoc.length + fc.calls.deleteUser.length;

// ---------- крок підтвердження ----------
await select('2026-06');
await click('btn-cloud');
assert.deepEqual([hidden('sync-container'), hidden('delete-container')], [false, true]);
await click('btn-delete-account');
assert.deepEqual([hidden('sync-container'), hidden('delete-container')], [true, false]);
assert.equal(getEl('deleteTitle').textContent, 'Видалити акаунт a@x.pl?');
assert.equal(getEl('deleteLocalData').attrs['aria-checked'], 'false', 'за замовчуванням дані телефона лишаються');
assert.equal(getEl('cloudSheet').attrs['aria-labelledby'], 'deleteTitle');
assert.equal(hidden('btn-delete-saved'), true, 'на сайті кнопки збереженого пароля немає');
assert.equal(deletions() + fc.calls.reauth.length, 0, 'відкриття кроку нічого не робить');
// «Скасувати» повертає назад і стирає пароль
getEl('deletePassword').value = 'abc'; await click('deleteLocalData'); await click('btn-delete-cancel');
assert.deepEqual([hidden('sync-container'), hidden('delete-container'), getEl('deletePassword').value], [false, true, '']);
await click('btn-delete-account'); assert.equal(getEl('deleteLocalData').attrs['aria-checked'], 'false', 'повзунок знову вимкнений');
// пароль підтвердження — не поле місяця
const writesBefore = fc.calls.setDoc.length;
await type('deletePassword', 'zz-typed'); await click('btn-cloud-close');
assert.equal(getEl('deletePassword').value, '', 'закрита панель стирає пароль');
await open('Богдан'); await open('Анна'); await select('2026-06');
assert.equal(fc.calls.setDoc.length, writesBefore, 'введення пароля не робить місяць «незбереженим»');

// ---------- без мережі ----------
await openStep();
await offline(true);
assert.deepEqual([getEl('btn-delete-forever').disabled, hidden('deleteOfflineHint')], [true, false], 'без мережі кнопка неактивна, є пояснення');
await confirm();
assert.equal(deletions() + fc.calls.reauth.length, 0);
await offline(false);
assert.deepEqual([getEl('btn-delete-forever').disabled, hidden('deleteOfflineHint')], [false, true]);

// ---------- пароль ----------
const cloudBefore = cloudPaths('u_a'), localBefore = localData('prof_');
await confirm('');
assert.deepEqual([error('deletePasswordError'), fc.calls.reauth.length], [dict.uk.errDeletePwdEmpty, 0]);
await confirm('wrong');
assert.deepEqual([error('deletePasswordError'), error('deleteError'), deletions()], [dict.uk.errDeletePwd, '', 0]);
assert.deepEqual(fc.calls.reauth.at(-1), { uid: 'u_a', email: 'a@x.pl', password: 'wrong' });
assert.deepEqual([cloudPaths('u_a'), localData('prof_')], [cloudBefore, localBefore], 'неправильний пароль — нічого не видалено');
assert.deepEqual([hidden('delete-container'), getEl('btn-delete-forever').disabled], [false, false]);
fc.mode.reauth = 'auth/too-many-requests'; await confirm();
assert.deepEqual([error('deleteError'), error('deletePasswordError'), deletions()], [failed(dict.uk.errTooMany), '', 0]);
fc.mode.reauth = 'ok';

// ---------- помилка копіювання → нічого не видалено ----------
for (const mode of ['fail', 'hang']) {
  fc.mode.server = mode; await confirm(); await sleep(80);
  assert.deepEqual([error('deleteError'), toast(), deletions()], [failed(dict.uk.errCloudSilent), failed(dict.uk.errCloudSilent), 0], mode);
  assert.deepEqual([cloudPaths('u_a'), localData('prof_'), !!entry('Анна').cloud], [cloudBefore, localBefore, true], mode);
}
fc.mode.server = 'ok';
const setItem = localStorage.setItem;
localStorage.setItem = (k, v) => { if (k.startsWith('prof_paaaaaa__')) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); setItem(k, v); };
await confirm();
localStorage.setItem = setItem;
assert.deepEqual([error('deleteError'), deletions(), cloudPaths('u_a')], [failed(dict.uk.errStorage), 0, cloudBefore]);

// ---------- правила не дозволяють delete ----------
fc.mode.deleteDoc = 'denied'; await confirm();
assert.equal(error('deleteError'), partial(dict.uk.errDeleteRules));
assert.deepEqual([fc.calls.deleteUser.length, cloudPaths('u_a'), !!entry('Анна').cloud], [0, cloudBefore, true]);
fc.mode.deleteDoc = 'ok';

// ---------- обрив посеред видалення: акаунт лишається, копія повна, повтор безпечний ----------
// обрив: режим помилки вмикається після п'ятого видалення
let calls = 0;
const origSet = fc.docs.delete.bind(fc.docs);
fc.docs.delete = path => { const r = origSet(path); if (++calls === 5) fc.mode.deleteDoc = 'fail'; return r; };
await confirm();
fc.docs.delete = origSet; fc.mode.deleteDoc = 'ok';
assert.equal(error('deleteError'), partial(dict.uk.errCloudSilent));
assert.deepEqual([cloudPaths('u_a').length, fc.calls.deleteUser.length, !!entry('Анна').cloud], [cloudBefore.length - 5, 0, true]);
const copied = () => ids.filter(id => store.has(`prof_paaaaaa__guest_month_${id}`));
assert.equal(copied().length, 20, 'усі місяці вже на телефоні до першого видалення');

// ---------- під час видалення панель не закривається ----------
fc.mode.deleteDoc = 'hang';
getEl('deletePassword').value = PASSWORD; const tap = fire(getEl('btn-delete-forever'), 'click'); await sleep(20);
assert.deepEqual([getEl('btn-delete-forever').disabled, getEl('btn-delete-cancel').disabled, getEl('btn-delete-forever').textContent], [true, true, dict.uk.deleteBusy]);
assert.equal(window.salaryBack(), true); assert.equal(hidden('cloudSheet'), false);
await tap; await sleep(150);
assert.deepEqual([getEl('btn-delete-forever').disabled, getEl('btn-delete-cancel').disabled], [false, false]);
fc.mode.deleteDoc = 'ok';
// deleteUser не вдався: документів уже немає, акаунт є
fc.mode.deleteUser = 'auth/network-request-failed'; await confirm();
assert.deepEqual([error('deleteError'), cloudPaths('u_a'), !!entry('Анна').cloud, copied().length], [partial(dict.uk.errNetwork), [], true, 20]);
fc.mode.deleteUser = 'ok';
// повтор: профіль налаштувань у хмарі вже немає — копія на телефоні лишається
await confirm();
assert.equal(fc.calls.deleteUser.at(-1), 'u_a');
assert.equal(toast(), dict.uk.toastAccountDeleted);
assert.deepEqual([cloudPaths('u_a'), fc.users.has('a@x.pl'), !!entry('Анна'), !!entry('Анна').cloud, state().active], [[], false, true, false, 'paaaaaa'], 'профіль став локальним');
assert.equal(copied().length, 20, 'локальна копія всіх місяців');
assert.equal(JSON.parse(store.get('prof_paaaaaa__user_profile_guest')).baseSalary, 8100);
assert.ok(![...store.keys()].some(k => k.includes('u_a')), 'копій акаунта на телефоні не лишилось');
assert.deepEqual(JSON.parse(store.get('known_emails')), ['b@x.pl', 'c@x.pl'], 'адресу видаленого акаунта забуто');
assert.deepEqual([hidden('cloudSheet'), getEl('deletePassword').value, getEl('btn-cloud').attrs['data-state']], [true, '', 'out']);
assert.deepEqual([cloudPaths('u_b').length, cloudPaths('u_c').length], [2, 2], 'інші акаунти не чіпаються');
await select('2026-06'); assert.equal(getEl('morningShifts').value, '18');

// ---------- повзунок вимкнений, незбережений місяць: спершу запис, він є в копії ----------
await open('Віра'); await select('2026-06'); await type('morningShifts', '17');
fc.mode.setDoc = 'denied'; const untouched = deletions(); await openStep(); await confirm();
assert.deepEqual([toast(), deletions(), cloudPaths('u_c').length], [dict.uk.toastDeleteAccountBlocked.replace('{reason}', dict.uk.errPermission), untouched, 2], 'не записався — нічого не видалено');
assert.deepEqual([!!entry('Віра').cloud, getEl('btn-delete-forever').disabled], [true, false]);
fc.mode.setDoc = 'ok';
// збережений пароль (Android): лише заповнює поле й лише для цього акаунта
let savedLogin = { id: 'b@x.pl', password: 'other' };
globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { SalaryCredentials: { get: async () => savedLogin, save: async () => ({}) } } };
await click('btn-delete-cancel'); await click('btn-delete-account');
assert.equal(hidden('btn-delete-saved'), false);
const before = deletions();
await click('btn-delete-saved');
assert.deepEqual([toast(), getEl('deletePassword').value], [dict.uk.errOtherAccountPwd, '']);
savedLogin = { id: 'C@x.pl', password: PASSWORD }; await click('btn-delete-saved');
assert.deepEqual([getEl('deletePassword').value, deletions()], [PASSWORD, before], 'саме видалення — окремою кнопкою');
delete globalThis.Capacitor;
await click('btn-delete-forever'); await sleep(150);
assert.deepEqual([cloudPaths('u_c'), !!entry('Віра').cloud], [[], false]);
assert.equal(JSON.parse(store.get('prof_pcccccc__guest_month_2026-06')).morningShifts, '17');

// ---------- повзунок увімкнено: профіль і його ключі видаляються ----------
await open('Богдан'); await select('2026-06'); await type('morningShifts', '9');
await openStep(); await click('deleteLocalData');
assert.equal(getEl('deleteLocalData').attrs['aria-checked'], 'true');
const writes = fc.calls.setDoc.length;
await confirm();
assert.deepEqual([cloudPaths('u_b'), fc.users.has('b@x.pl'), entry('Богдан'), fc.calls.setDoc.length], [[], false, undefined, writes], 'незбережене нікуди не пишеться');
assert.ok(![...store.keys()].some(k => k.startsWith('prof_pbbbbbb__') || k.includes('u_b')), 'ключів профілю не лишилось');
assert.deepEqual([state().list.length, toast()], [2, dict.uk.toastAccountDeleted]);
assert.ok(store.has('prof_paaaaaa__guest_month_2026-06'), 'інші профілі на місці');

// ---------- пароль ніде не записаний ----------
assert.ok(![...store.values()].some(v => v.includes(PASSWORD) || v.includes('zz-typed')), 'пароль не в localStorage');
assert.ok(!JSON.stringify(fc.calls.setDoc).includes(PASSWORD) && !JSON.stringify(fc.calls.setDoc).includes('"deletePassword":'), 'пароль не в хмарі');

// ---------- єдиний профіль з увімкненим повзунком → перший запуск ----------
await open('Віра'); await click('btn-profile-delete'); await click('btn-profile-delete-yes');
fc.users.set('d@x.pl', 'u_d');
await click('btn-cloud'); getEl('email').value = 'd@x.pl'; getEl('password').value = PASSWORD;
getEl('healthConsent').attrs['aria-checked'] = 'true';
await getEl('loginForm').handlers.submit[0]({ preventDefault() {} }); await sleep(150);
if (!hidden('merge-container')) await click('btn-merge-cloud');
assert.deepEqual([state().list.length, entry('Анна').cloud.uid], [1, 'u_d']);
await click('btn-delete-account'); await click('deleteLocalData');
putCloud('u_d', '2026-04', month(1));
const dropped = fc.docs.delete.bind(fc.docs);
let late = false;                                    // інший пристрій записує місяць уже після читання списку
fc.docs.delete = path => { if (!late) { late = true; putCloud('u_d', '2026-03', month(2)); } return dropped(path); };
await confirm();
fc.docs.delete = dropped;
assert.equal(late, true);
assert.deepEqual([store.has('profiles_v1'), cloudPaths('u_d'), fc.users.has('d@x.pl')], [false, [], false]);
assert.ok(![...store.keys()].some(k => /guest_month_|user_profile_|prof_|cloud_month_/.test(k)), 'даних профілів на телефоні немає');
assert.equal(body.classList.contains('first-run'), true, 'знову перший запуск');

console.log('OK: видалення акаунта (без мережі неактивна, неправильний пароль і помилка копіювання — нічого не видалено, правила, обрив і повтор, копія на телефоні або видалення профілю, перший запуск, пароль не зберігається)');
process.exit(0);
