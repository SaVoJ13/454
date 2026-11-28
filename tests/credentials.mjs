/* Менеджер паролів Android (js/credentials.js + плагін SalaryCredentials): кнопка «Увійти зі збереженим паролем» лише в
   застосунку, вхід вибраним записом, пропозиція зберегти пароль після ручного входу й реєстрації, скасування без помилок.
   app.js на фейковому DOM, фейковому Firebase і фейковому плагіні. Нативну частину перевіряє лише збірка й телефон. */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { installFakeDom } from './fake-dom.mjs';
import { fakeCloud } from './fake-cloud.mjs';
import { credentialsAvailable, getSavedLogin, offerSaveLogin } from '../js/credentials.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(root, p), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 1. Доступність: лише нативна платформа із зареєстрованим плагіном ----------
const plugin = { get: async () => ({ none: true }), save: async () => ({ saved: true }) };
for (const [title, cap, expected] of [
  ['сайт (Capacitor немає)', undefined, false],
  ['Capacitor у браузері', { isNativePlatform: () => false, Plugins: { SalaryCredentials: plugin } }, false],
  ['застосунок без плагіна', { isNativePlatform: () => true, Plugins: {} }, false],
  ['застосунок із плагіном', { isNativePlatform: () => true, Plugins: { SalaryCredentials: plugin } }, true]
]) {
  globalThis.Capacitor = cap;
  assert.equal(credentialsAvailable(), expected, title);
  if (!expected) {
    assert.deepEqual(await getSavedLogin(), { error: true }, title);
    assert.equal(await offerSaveLogin('a@x.pl', 'secret'), false, title);
  }
}
// відповіді плагіна; збої не кидаються назовні
const answer = async (method, reply) => { plugin[method] = async () => { if (reply instanceof Error) throw reply; return reply; }; };
for (const [reply, expected] of [
  [{ id: 'a@x.pl', password: 'p1' }, { id: 'a@x.pl', password: 'p1' }],
  [{ cancelled: true }, { cancelled: true }], [{ none: true }, { none: true }],
  [{ id: 'a@x.pl' }, { error: true }], [{}, { error: true }], [new Error('boom'), { error: true }]
]) { await answer('get', reply); assert.deepEqual(await getSavedLogin(), expected); }
for (const [reply, expected] of [[{ saved: true }, true], [{ cancelled: true }, false], [new Error('boom'), false]]) {
  await answer('save', reply); assert.equal(await offerSaveLogin('a@x.pl', 'p1'), expected);
}

// ---------- 2. app.js у «застосунку» ----------
const calls = { get: 0, save: [] };
let reply = { cancelled: true }, saveReply = { saved: true };
plugin.get = async () => { calls.get++; if (reply instanceof Error) throw reply; return reply; };
plugin.save = async options => { calls.save.push(options); if (saveReply instanceof Error) throw saveReply; return saveReply; };
globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { SalaryCredentials: plugin } };

const { getEl, fire, store } = installFakeDom();
const fc = fakeCloud({ accounts: { 'me@x.pl': 'u_me', 'other@x.pl': 'u_other' } });
globalThis.__salaryTest = { cloudLoader: async () => fc.stub, saveTimeoutMs: 60, now: new Date(2026, 5, 15, 12).getTime() };
const logged = [];
for (const m of ['log', 'info', 'warn', 'error', 'debug']) { const real = console[m]; console[m] = (...a) => { logged.push(a.map(String).join(' ')); if (m === 'error') real(...a); }; }
store.set('lang', 'uk'); store.set('guest_month_2026-05', JSON.stringify({ morningShifts: '3' }));
const { dict } = await import('../js/i18n.js');
await import('../js/app.js');
await sleep(80);

const hidden = id => getEl(id).classList.contains('hidden');
const click = async id => { if (id === 'btn-saved-login') getEl('healthConsent').attrs['aria-checked'] = 'true';   // 1.23.1: вхід і реєстрація — лише з увімкненою згодою (tests/consent.mjs)
  await fire(getEl(id), 'click'); await sleep(60); };
const toast = () => getEl('toast').innerText;
const clearToast = () => { getEl('toast').innerText = ''; };
const submit = async (email, password) => {
  getEl('email').value = email; getEl('password').value = password;
  getEl('healthConsent').attrs['aria-checked'] = 'true';
  await getEl('loginForm').handlers.submit[0]({ preventDefault() {} }); await sleep(60);
};
const cloudOf = () => JSON.parse(store.get('profiles_v1')).list[0].cloud;
const logout = async () => { await click('btn-logout'); assert.equal(cloudOf(), undefined, 'вихід'); };

await click('btn-cloud');
assert.equal(hidden('btn-saved-login'), false, 'у режимі «Вхід» кнопка видна');
await click('authModeRegister'); assert.equal(hidden('btn-saved-login'), true, 'у реєстрації кнопки немає');
await click('authModeLogin'); assert.equal(hidden('btn-saved-login'), false);

// скасування — без повідомлень і без входу; «немає записів» — коротке повідомлення; збій плагіна — повідомлення
clearToast(); await click('btn-saved-login');
assert.deepEqual([calls.get, toast(), fc.calls.signIn.length], [1, '', 0], 'скасування — тиша');
reply = { none: true }; await click('btn-saved-login');
assert.deepEqual([toast(), fc.calls.signIn.length], [dict.uk.toastNoSavedPwd, 0]);
reply = new Error('get_failed'); await click('btn-saved-login');
assert.deepEqual([toast(), fc.calls.signIn.length], [dict.uk.toastSavedPwdErr, 0]);

// невдалий вхід збереженим паролем: звичайна помилка, пароль у полі не лишається, save не викликається
reply = { id: 'me@x.pl', password: 'saved-secret-9' }; fc.mode.auth = 'auth/invalid-credential';
await click('btn-saved-login'); fc.mode.auth = null;
assert.equal(toast(), dict.uk.toastLoginErr + dict.uk.errInvalidCred);
assert.deepEqual([getEl('password').value, calls.save.length, cloudOf()], ['', 0, undefined]);

// get → заповнені поля й одразу вхід з перевірками підключення; save не викликається
await click('btn-saved-login');
assert.deepEqual(fc.calls.signIn.at(-1), { appName: 'p_default', email: 'me@x.pl', password: 'saved-secret-9' });
assert.equal(cloudOf().uid, 'u_me', 'профіль підключено');
assert.deepEqual([getEl('email').value, getEl('password').value, calls.save.length], ['me@x.pl', '', 0], 'після get пароль не пропонується зберегти');
await logout();

// ті самі перевірки: акаунт, зайнятий іншим профілем, відхиляється
const state = JSON.parse(store.get('profiles_v1'));
state.list.push({ id: 'pother1', name: 'Другий', createdAt: '', cloud: { uid: 'u_other', email: 'other@x.pl', appName: 'p_pother1' } });
const { setActiveProfile } = await import('../js/profiles.js');
// список змінюється через сам застосунок: створюємо другий профіль і підключаємо його вручну
await click('btn-profile-add'); getEl('profileName').value = 'Другий'; await click('btn-save-profile');
await click('btn-cloud'); await submit('other@x.pl', 'typed-secret-1');
assert.deepEqual(calls.save, [{ id: 'other@x.pl', password: 'typed-secret-1' }], 'ручний вхід → save({ id: email, password })');
window.salaryBack();
const first = getEl('profileList').children[0]; await first.handlers.click[0](); await sleep(60);
await click('btn-cloud'); reply = { id: 'other@x.pl', password: 'x-secret' };
await click('btn-saved-login');
assert.equal(toast(), dict.uk.errTaken.replace('{name}', 'Другий'), 'перевірка «акаунт уже підключено» діє');
assert.deepEqual([cloudOf(), calls.save.length], [undefined, 1]);

// невдалий ручний вхід — без save
fc.mode.auth = 'auth/invalid-credential'; await submit('me@x.pl', 'wrong'); fc.mode.auth = null;
assert.equal(calls.save.length, 1);

// реєстрація → save; відмова чи збій збереження не заважає і не показує помилку
await click('authModeRegister'); saveReply = new Error('save_failed'); clearToast();
await submit(' New@X.pl ', 'new-secret-2');
assert.deepEqual(calls.save.at(-1), { id: 'new@x.pl', password: 'new-secret-2' }, 'реєстрація → save');
assert.equal(cloudOf().email, 'new@x.pl'); assert.ok(!toast().includes('Помилка'), `без помилки: ${toast()}`);

// сеанс завершено: чужий акаунт відхиляється — пароль не пропонується зберегти
saveReply = { cancelled: true };
fc.auth('p_default').currentUser = null; await fc.emit('p_default'); await sleep(40);
const saves = calls.save.length;
await submit('me@x.pl', 'typed-secret-3');
assert.equal(toast(), dict.uk.errWrongAccount.replace('{email}', 'new@x.pl')); assert.equal(calls.save.length, saves);

// пароль не лишається на пристрої й не пишеться в консоль
const secrets = /saved-secret|typed-secret|new-secret|x-secret/;
assert.ok(![...store.values()].some(v => secrets.test(v)), 'паролів у сховищі немає');
assert.ok(!logged.some(line => secrets.test(line)), 'паролів у консолі немає');

// переклади
await click('langPl');
for (const k of ['btnSavedLogin', 'toastNoSavedPwd', 'toastSavedPwdErr']) assert.ok(dict.uk[k] && dict.pl[k] && dict.uk[k] !== dict.pl[k], k);
assert.equal(dict.uk.btnSavedLogin, 'Увійти зі збереженим паролем'); assert.equal(dict.pl.btnSavedLogin, 'Zaloguj zapisanym hasłem');

// ---------- 3. Розмітка ----------
const html = read('index.html');
const auth = html.slice(html.indexOf('id="auth-container"'), html.indexOf('id="merge-container"'));
assert.ok(/<button type="button" id="btn-saved-login" class="btn with-icon hidden"><svg[^>]*><use href="#i-key"\/><\/svg>/.test(auth), 'прихована за замовчуванням, вторинний стиль, значок ключа');
assert.ok(auth.indexOf('id="btn-saved-login"') < auth.indexOf('id="loginForm"'), 'кнопка над полями');

// ---------- 4. Нативна частина (на сайті папки android/ немає) ----------
const java = 'android/app/src/main/java/com/savoj/salary/';
if (existsSync(join(root, java))) {
  const src = read(`${java}CredentialsPlugin.java`);
  assert.ok(src.includes('@CapacitorPlugin(name = "SalaryCredentials")') && src.includes('new GetPasswordOption()') && src.includes('new CreatePasswordRequest('));
  assert.ok(!/\bLog\.|Logger\.|System\.out|printStackTrace|SharedPreferences|getMessage\(\)/.test(src), 'плагін нічого не журналює й не зберігає');
  const main = read(`${java}MainActivity.java`);
  assert.ok(main.indexOf('registerPlugin(CredentialsPlugin.class)') > 0 && main.indexOf('registerPlugin(CredentialsPlugin.class)') < main.indexOf('super.onCreate('), 'реєстрація до super.onCreate');
  assert.ok(main.includes('window.salaryBack'), 'обробка «Назад» на місці');
  assert.equal(JSON.parse(read('capacitor.config.json')).loggingBehavior, 'none', 'журнал Capacitor писав би дані виклику save() з паролем');
}

process.stdout.write('OK: менеджер паролів (лише в застосунку, get → вхід, save після ручного входу й реєстрації, не після get, скасування без помилки, паролі не зберігаються)\n');
process.exit(0);
