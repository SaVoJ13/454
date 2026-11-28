/* 1.23.1: згода на дані про здоров'я (art. 9 ust. 2 lit. a RODO). Без неї не можна увійти чи зареєструватись; підключений
   раніше профіль бачить панель «Потрібна згода», і в хмару нічого не пишеться, доки згоди немає.
   app.js на фейковому DOM і фейковому Firebase. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDom, findAll } from './fake-dom.mjs';
import { fakeCloud } from './fake-cloud.mjs';

const { getEl, fire, fireWindow, store } = installFakeDom();
const fc = fakeCloud({ accounts: { 'a@x.pl': 'u_a', 'b@x.pl': 'u_b', 'c@x.pl': 'u_c', 'd@x.pl': 'u_d', 'e@x.pl': 'u_e', 's@x.pl': 'u_s' } });
for (const id of ['switchAsk', 'switchBackdrop', 'cloudSheet']) getEl(id).classList.add('hidden');   // як у розмітці
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { dict } = await import('../js/i18n.js');

const month = (morning, extra = {}) => ({ baseSalary: '6000', morningShifts: String(morning), scheduleDays: '20', bonusTotalPct: 15, ...extra });
const putCloud = (uid, id, data) => fc.docs.set(`users/${uid}/months/${id}`, data);
const profilePath = uid => `users/${uid}/profile/userProfile`;
const settings = { baseSalary: 8100, under26: 'no', ppk: 'no', insurance: 'no', extraDeduction: 0 };
const ids = Array.from({ length: 20 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`);
for (const uid of ['u_a', 'u_b', 'u_s']) { fc.docs.set(profilePath(uid), { ...settings }); putCloud(uid, '2026-06', month(3, { l4Days: '2' })); }
ids.forEach((id, i) => putCloud('u_b', id, month(i + 1)));
const given = { v: '2026-11-28', at: '2026-11-28T10:00:00.000Z' };
fc.docs.set(profilePath('u_c'), { ...settings, healthConsent: given });      // згоду дано на іншому пристрої
putCloud('u_c', '2026-06', month(7));

const profile = (id, name, uid) => ({ id, name, createdAt: '', ...(uid ? { cloud: { uid, email: `${uid.slice(2)}@x.pl`, appName: `p_${id}` } } : {}) });
store.set('lang', 'uk');
store.set('profiles_v1', JSON.stringify({ active: 'paaaaaa', list: [profile('paaaaaa', 'Анна', 'u_a'), profile('pbbbbbb', 'Богдан', 'u_b'), profile('pcccccc', 'Віра', 'u_c'), profile('default', 'Дім'), profile('psssssss', 'Сервер', 'u_s')] }));
for (const [id, uid] of [['paaaaaa', 'u_a'], ['pbbbbbb', 'u_b'], ['pcccccc', 'u_c'], ['psssssss', 'u_s']]) fc.auth(`p_${id}`).currentUser = { uid, email: `${uid.slice(2)}@x.pl` };
store.set('guest_month_2026-06', JSON.stringify(month(4)));
store.set('user_profile_guest', JSON.stringify({ ...settings, baseSalary: 7700 }));
globalThis.__salaryTest = { cloudLoader: async () => fc.stub, saveTimeoutMs: 60, now: new Date(2026, 5, 15, 12).getTime() };
console.warn = () => {};
await import('../js/app.js');
await sleep(150);

const body = getEl('app-body');
const hidden = id => getEl(id).classList.contains('hidden');
const click = async id => { await fire(getEl(id), 'click'); await sleep(100); };
const state = () => JSON.parse(store.get('profiles_v1'));
const entry = name => state().list.find(p => p.name === name);
const pill = name => getEl('profileList').children.find(b => findAll(b, n => n.className === 'prof-name')[0].textContent === name);
const open = async name => { await pill(name).handlers.click[0](); await sleep(120); };
const select = async id => { getEl('monthSelect').value = id; await fire(body, 'change', getEl('monthSelect')); await sleep(60); };
const type = async (id, value) => { getEl(id).value = value; await fire(body, 'input', getEl(id)); await sleep(20); };
const toast = () => getEl('toast').innerText;
const offline = async on => { navigator.onLine = !on; await fireWindow(on ? 'offline' : 'online'); await sleep(100); };
const writes = () => fc.calls.setDoc.length;
const view = () => ['auth', 'sync', 'merge', 'delete', 'consent'].filter(v => !hidden(`${v}-container`) && !hidden('cloudSheet')).join();
const agreed = () => getEl('healthConsent').attrs['aria-checked'] === 'true';
const isConsent = c => !!c && c.v === '2026-11-28' && !Number.isNaN(Date.parse(c.at)) && Object.keys(c).sort().join() === 'at,v';

// ---------- наявний профіль без згоди: панель відкривається сама ----------
assert.equal(view(), 'consent', 'перше відкриття — панель «Потрібна згода»');
assert.equal(getEl('cloudSheet').attrs['aria-labelledby'], 'consentTitle');
assert.equal(writes(), 0);
await click('btn-cloud-close'); assert.equal(view(), '');
await click('btn-cloud'); assert.equal(view(), 'consent', 'кнопка хмари — та сама панель'); await click('btn-cloud-close');

// ---------- без згоди в хмару нічого не пишеться ----------
await select('2026-06'); await type('morningShifts', '11');
await click('btn-sync-up-calc');
assert.deepEqual([writes(), toast(), view()], [0, dict.uk.toastSaveNoConsent, 'consent']);
await click('btn-cloud-close');
await open('Дім');
assert.deepEqual([state().active, writes(), toast()], ['paaaaaa', 0, dict.uk.toastSwitchBlocked.replace('{reason}', dict.uk.consentReason)], 'перемикання зі зміненим місяцем — не пишемо й не губимо');
assert.equal(view(), 'consent'); await click('btn-cloud-close');
await click('btn-save-profile');
assert.deepEqual([writes(), toast(), view()], [0, dict.uk.toastProfLocalOnly, 'consent'], 'налаштування профілю теж лише на телефоні');
assert.equal(fc.docs.get(profilePath('u_a')).healthConsent, undefined);

// ---------- без мережі ----------
await offline(true);
assert.deepEqual([getEl('btn-consent-disconnect').disabled, hidden('consentOfflineHint')], [true, false], '«Відключити» без мережі неактивна, є пояснення');
await click('btn-consent-agree'); await click('btn-consent-disconnect');
assert.deepEqual([writes(), !!entry('Анна').cloud, toast().startsWith(dict.uk.toastLogoutErr)], [0, true, true]);
await offline(false);
assert.deepEqual([getEl('btn-consent-disconnect').disabled, hidden('consentOfflineHint')], [false, true]);

// ---------- «Погоджуюсь» ----------
fc.mode.setDoc = 'denied'; await click('btn-consent-agree');
assert.deepEqual([toast(), view(), store.has('health_consent_u_a')], [dict.uk.consentSaveErr.replace('{reason}', dict.uk.errPermission), 'consent', false]);
fc.mode.setDoc = 'ok';
let before = writes();
await click('btn-consent-agree');
assert.equal(writes(), before + 1);
assert.deepEqual([fc.calls.setDoc.at(-1).path, Object.keys(fc.calls.setDoc.at(-1).data)], [profilePath('u_a'), ['healthConsent']]);
const doc = fc.docs.get(profilePath('u_a'));
assert.ok(isConsent(doc.healthConsent));
assert.equal(doc.baseSalary, 8100, 'налаштування в хмарі не змінені');
assert.ok(Object.keys(doc).length <= 10, 'правила: не більше 10 полів профілю');
assert.deepEqual([view(), toast()], ['', dict.uk.consentSaved]);
await click('btn-cloud'); assert.equal(view(), 'sync'); await click('btn-cloud-close');
await click('btn-sync-up-calc');
assert.equal(fc.docs.get('users/u_a/months/2026-06').morningShifts, '11', 'зі згодою збереження працює');
await click('btn-save-profile');
assert.ok(isConsent(fc.docs.get(profilePath('u_a')).healthConsent), 'збереження профілю згоду не стирає');
assert.ok(!('healthConsent' in JSON.parse(store.get('user_profile_u_a'))), 'у копії налаштувань згоди немає');

// ---------- згода з іншого пристрою: панелі немає ----------
await open('Віра');
assert.deepEqual([view(), store.has('health_consent_u_c')], ['', true]);
await select('2026-06'); await type('morningShifts', '8'); await click('btn-sync-up-calc');
assert.equal(fc.docs.get('users/u_c/months/2026-06').morningShifts, '8');

// ---------- сервер мовчить: чи є згода, невідомо — не пишемо ----------
fc.mode.server = 'fail'; before = writes();
await open('Сервер'); await select('2026-06'); await type('morningShifts', '5'); await click('btn-sync-up-calc');
assert.deepEqual([view(), writes(), toast()], ['', before, dict.uk.toastSaveOffline]);
await select('2026-05'); fc.mode.server = 'ok';

// ---------- «Відключити від хмари»: копія всіх даних, незбережений місяць лишається на телефоні, у хмару нічого ----------
await open('Богдан');
assert.equal(view(), 'consent');
await click('btn-cloud-close'); await select('2026-06'); await type('morningShifts', '27');
await click('btn-cloud'); before = writes();
fc.mode.server = 'fail'; await click('btn-consent-disconnect'); await sleep(100);
assert.deepEqual([!!entry('Богдан').cloud, writes()], [true, before], 'копія не вдалась — профіль підключений');
fc.mode.server = 'ok'; await click('btn-cloud-close'); await select('2026-06'); await type('morningShifts', '27'); await open('Богдан');
await click('btn-cloud'); await click('btn-consent-disconnect'); await sleep(100);
assert.deepEqual([!!entry('Богдан').cloud, writes(), fc.auth('p_pbbbbbb').currentUser], [false, before, null]);
assert.equal(ids.filter(id => store.has(`prof_pbbbbbb__guest_month_${id}`)).length, 20, 'усі місяці скопійовано');
assert.equal(JSON.parse(store.get('prof_pbbbbbb__guest_month_2026-06')).morningShifts, '27', 'незбережене — у копії на телефоні');
assert.equal(fc.docs.get('users/u_b/months/2026-06').morningShifts, '18', 'у хмарі не змінено');
const local = JSON.parse(store.get('prof_pbbbbbb__user_profile_guest'));
assert.deepEqual([local.baseSalary, 'healthConsent' in local], [8100, false]);

// ---------- вхід і реєстрація без згоди неможливі ----------
await click('btn-cloud-close'); await click('btn-cloud');
assert.equal(view(), 'auth');
const authButtons = () => ['btn-login', 'btn-register', 'btn-saved-login'].map(id => getEl(id).disabled);
assert.deepEqual([agreed(), authButtons()], [false, [true, true, true]]);
const signIns = () => fc.calls.signIn.length + fc.calls.signUp.length;
let picked = 0;
globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { SalaryCredentials: { get: async () => { picked++; return { id: 'd@x.pl', password: 'secret' }; }, save: async () => ({}) } } };
const fill = email => { getEl('email').value = email; getEl('password').value = 'secret'; };
const submit = async () => { await getEl('loginForm').handlers.submit[0]({ preventDefault() {} }); await sleep(120); };
before = writes();
fill('d@x.pl'); await submit();
await click('authModeRegister'); await click('btn-register'); await submit();
await click('authModeLogin'); await click('btn-saved-login');
assert.deepEqual([signIns(), picked, writes(), toast()], [0, 0, before, dict.uk.consentRequired]);
await click('healthConsent');
assert.deepEqual([agreed(), authButtons()], [true, [false, false, false]]);
await click('healthConsent'); assert.deepEqual(authButtons(), [true, true, true]);
await click('healthConsent'); await click('btn-cloud-close'); await click('btn-cloud');
assert.deepEqual([agreed(), authButtons()], [false, [true, true, true]], 'закрита панель — згоду треба ввімкнути знову');

// помилка запису згоди під час підключення: профіль локальний, місяці не вивантажені
await click('btn-cloud-close'); await open('Дім'); await click('btn-cloud'); await click('healthConsent');
fc.mode.setDoc = 'denied'; fill('d@x.pl'); before = writes(); await submit();
assert.deepEqual([!!entry('Дім').cloud, writes() - before, fc.calls.setDoc.at(-1).path, fc.docs.has('users/u_d/months/2026-06')], [false, 1, profilePath('u_d'), false]);
fc.mode.setDoc = 'ok';
// зі збереженим паролем і згодою: спершу згода, потім дані
if (hidden('cloudSheet')) await click('btn-cloud');
if (!agreed()) await click('healthConsent');
before = writes(); await click('btn-saved-login'); await sleep(150);
assert.equal(picked, 1);
assert.deepEqual(fc.calls.setDoc.slice(before).map(w => [w.path, 'healthConsent' in w.data]), [[profilePath('u_d'), true], ['users/u_d/months/2026-06', false], [profilePath('u_d'), false]]);
assert.ok(isConsent(fc.docs.get(profilePath('u_d')).healthConsent));
assert.deepEqual([fc.docs.get(profilePath('u_d')).baseSalary, entry('Дім').cloud.uid], [7700, 'u_d']);
assert.ok(Object.keys(fc.docs.get(profilePath('u_d'))).length <= 10);
delete globalThis.Capacitor;

// документ профілю лише зі згодою (налаштувань ще немає) — налаштування телефона все одно вивантажуються
if (!hidden('cloudSheet')) await click('btn-cloud-close');
await open('Богдан');
fc.docs.set(profilePath('u_e'), { healthConsent: given });
await click('btn-cloud'); await click('healthConsent'); fill('e@x.pl'); await submit();
if (view() === 'merge') await click('btn-merge-cloud');
assert.deepEqual([entry('Богдан').cloud.uid, fc.docs.get(profilePath('u_e')).baseSalary], ['u_e', 8100]);

// реєстрація зі згодою
if (!hidden('cloudSheet')) await click('btn-cloud-close');
await click('btn-profile-add'); getEl('profileName').value = 'Новий'; await click('btn-save-profile');
await click('btn-cloud'); await click('authModeRegister'); await click('healthConsent'); fill('new@x.pl'); await click('btn-register'); await sleep(150);
const registered = fc.docs.get(profilePath(entry('Новий').cloud.uid));
assert.ok(isConsent(registered.healthConsent));
assert.deepEqual(Object.keys(registered).sort(), ['baseSalary', 'extraDeduction', 'healthConsent', 'insurance', 'ppk', 'under26']);

// повторний вхід після завершеного сеансу теж записує згоду
if (!hidden('cloudSheet')) await click('btn-cloud-close');
const app = entry('Новий').cloud.appName;
fc.auth(app).currentUser = null; await fc.emit(app); await sleep(60);
await click('btn-cloud'); assert.deepEqual([view(), agreed()], ['auth', false]);
before = writes(); fill('new@x.pl'); await submit(); assert.equal(writes(), before, 'без згоди повторного входу немає');
await click('healthConsent'); fill('new@x.pl'); await submit();
assert.deepEqual(fc.calls.setDoc.slice(before).map(w => Object.keys(w.data)), [['healthConsent']]);

// ---------- видалити акаунт можна й без згоди ----------
if (!hidden('cloudSheet')) await click('btn-cloud-close');
const uid = entry('Новий').cloud.uid;
delete fc.docs.get(profilePath(uid)).healthConsent; store.delete(`health_consent_${uid}`);
await open('Анна'); await open('Новий');
assert.equal(view(), 'consent');
await click('btn-consent-delete'); assert.equal(view(), 'delete');
await click('btn-delete-cancel'); assert.equal(view(), 'consent');
await click('btn-consent-delete'); getEl('deletePassword').value = 'secret'; before = writes(); await click('btn-delete-forever'); await sleep(150);
assert.deepEqual([fc.docs.has(profilePath(uid)), !!entry('Новий').cloud, writes()], [false, false, before]);

// ---------- розмітка ----------
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const auth = html.slice(html.indexOf('id="auth-container"'), html.indexOf('id="merge-container"'));
assert.ok(/<button type="button" role="switch" class="switch" id="healthConsent" aria-checked="false"/.test(auth), 'повзунок згоди вимкнений за замовчуванням');
assert.ok(auth.indexOf('id="healthConsent"') < auth.indexOf('id="btn-saved-login"') && auth.indexOf('id="healthConsent"') < auth.indexOf('id="btn-login"'), 'згода — над кнопками входу');
assert.ok(auth.includes('id="linkHealthConsent" href="https://savoj13.github.io/454/privacy.html"'));
assert.equal(dict.uk.healthConsentText, "Погоджуюсь на зберігання в хмарі моїх даних, зокрема про лікарняні (L4) і донорство крові. Згоду можна відкликати кнопкою «Відкликати згоду на дані про здоров'я» або видаливши акаунт.");
assert.equal(dict.pl.healthConsentText, 'Wyrażam zgodę na przechowywanie w chmurze moich danych, w tym o zwolnieniach lekarskich (L4) i oddawaniu krwi. Zgodę można wycofać przyciskiem „Wycofaj zgodę na dane o zdrowiu” albo usuwając konto.');

console.log('OK: згода на дані про здоров’я (без неї ні входу, ні запису; healthConsent; наявний профіль — «Погоджуюсь» / «Відключити» з копією; видалення без згоди)');
process.exit(0);
