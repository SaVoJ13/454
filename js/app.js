import { dict } from './i18n.js';
import { CONFIG, getNormHours, stateDaysFor, getMinWage, minWageInfo, compute, computeDailyUrlopBonus, nightHoursAdjustOf, shiftMonthId, effectiveBonusPct, l4BonusCut, hasBonusTotal, bonusSplit, setUserMinWages } from './calc.js';
import { formatPLN, formatAmount, showToast, monthList } from './utils.js';
import { deductionOf, checkDeduction } from './deduction.js';
import { deductionsBreakdown } from './breakdown.js';
import { parseMinWage, readUserMinWages, saveUserMinWage, minWageYears } from './minwage.js';
import { readKnownEmails, rememberEmail, forgetEmail, normalizeEmail } from './emails.js';
import { saveMonthCache, loadMonthCache, clearMonthCache, listMonthCache } from './monthcache.js';
import { pitBaseOf, pitExtra, yearToDate } from './pit.js';
import { collectPeriodStats, readGuestRecords, availableYears, normalizePeriod } from './stats.js';
import { credentialsAvailable, getSavedLogin, offerSaveLogin } from './credentials.js';
import { buildBackup, backupFileName, isBackupFileName, parseBackup, backupSummary, importAsNew, importReplace, byteLength, MAX_BYTES } from './backup.js';
import { isNativeApp, shareTextFile, canSaveToPhone, saveTextFile, cleanSharedFiles } from './nativefile.js';
import { drawIncomeChart, drawMixChart, drawMixLegend } from './charts.js';
import { ensureProfiles, readProfiles, activeProfile, displayName, profileStorage, createProfile, renameProfile, deleteProfile, setActiveProfile, checkName, isFirstRun, DEFAULT_ID, DEFAULT_APP, appNameFor, setProfileCloud, createCloudProfile, removeOnlyProfile } from './profiles.js';

/* Лише для тестів: tests/cloud.mjs підставляє фейковий Firebase і короткий таймаут. У браузері не задано. */
const TEST = globalThis.__salaryTest || {};
const SAVE_TIMEOUT_MS = () => TEST.saveTimeoutMs ?? 15000;

/* ХМАРА (Firebase) — опційна й не блокує старт.
   Спершу застосунок показує дані з пристрою (працює офлайн), Firebase (вбудований, js/fb-*.js) підвантажується у фоні
   (initCloud). Якщо модуль не завантажився, спроба повторюється при події online або при «Увійти» / «Створити акаунт».
   Кожен підключений профіль (profiles_v1, поле cloud) має власний екземпляр Firebase (cloudApi.instance(appName)) зі своєю
   сесією; перемикання профілів нічого не підписує й пароля не питає. */
let cloudApi = null;                 // модуль js/firebase.js після завантаження
let signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail;
let doc, setDoc, getDoc, collection, getDocs, getDocFromServer, getDocsFromServer, deleteDoc, deleteField;
let reauthenticateWithCredential, EmailAuthProvider, deleteUser;
let cloudPromise = null;
const subscribed = new Set();        // appName, на чиї зміни сесії вже підписані
const knownSessions = new Set();     // appName, для яких Firebase уже повідомив стан сесії (є вхід чи ні)
let busyApp = null;                  // appName, з яким зараз працює вхід / вихід — його події обробляє сама дія

function withTimeout(p, ms) {
  let t;
  const timeout = new Promise((_, reject) => { t = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

function initCloud() {
  if (cloudApi) return Promise.resolve(true);
  if (cloudPromise) return cloudPromise;
  cloudPromise = withTimeout(TEST.cloudLoader ? TEST.cloudLoader() : import('./firebase.js'), 15000)
    .then(m => {
      ({ signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail,
         doc, setDoc, getDoc, collection, getDocs, getDocFromServer, getDocsFromServer, deleteDoc, deleteField,
         reauthenticateWithCredential, EmailAuthProvider, deleteUser } = m);
      cloudApi = m;
      subscribe(DEFAULT_APP);                         // наявний вхід версій до 1.21.0 переноситься в окремий профіль
      profiles.list.forEach(p => { if (p.cloud) subscribe(p.cloud.appName); });
      renderCloud();
      return true;
    })
    .catch(err => {
      console.warn('Firebase недоступний:', err); cloudPromise = null;
      if (activeCloud()) markSync(false, activeCloud().uid);
      return false;
    });
  return cloudPromise;
}

function subscribe(appName) {
  if (!cloudApi || subscribed.has(appName)) return;
  subscribed.add(appName);
  cloudApi.onAuthStateChanged(cloudApi.instance(appName).auth, user => onSession(appName, user));
}

/* Зміна сесії одного екземпляра: перенесення старого входу або перезавантаження активного профілю, якщо це його екземпляр. */
function onSession(appName, user) {
  knownSessions.add(appName);
  if (busyApp === appName) return;
  if (appName === DEFAULT_APP && user && !profiles.list.some(p => p.cloud && p.cloud.uid === user.uid)) return migrateDefaultSession(user);
  const c = activeCloud();
  if (c && c.appName === appName) return showActiveProfile();
}

/* Вхід, що був у версіях до 1.21.0 (екземпляр [DEFAULT]): окремий новий профіль цього акаунта, без повторного входу.
   Локальні профілі не змінюються й не зливаються з хмарою. */
function migrateDefaultSession(user) {
  const t = dict[currentLang];
  const r = createCloudProfile(localStorage, { uid: user.uid, email: user.email || '', appName: DEFAULT_APP }, t.cloudSuffix, t.secProfile);
  if (!r.ok) return;
  profiles = r.state; profileEdit = null; profileDeleteId = null;
  setFirstRun(false);
  carryInWarned.clear();
  return showActiveProfile();
}

const activeCloud = () => activeProfile(profiles).cloud || null;
const cloudUid = () => { const c = activeCloud(); return c ? c.uid : null; };
const dbOf = c => cloudApi.instance(c.appName).db;
/* Сесія підключення c: є вхід саме цього uid у його екземплярі. */
function liveUser(c) {
  if (!c || !cloudApi || !subscribed.has(c.appName)) return null;
  const user = cloudApi.instance(c.appName).auth.currentUser;
  return user && user.uid === c.uid ? user : null;
}
/* Firebase повідомив, що входу для цього профілю більше немає (сесію скасовано чи стерто). */
const sessionExpired = c => !!c && !!cloudApi && knownSessions.has(c.appName) && !liveUser(c);

window.addEventListener('online', () => { initCloud(); });

const NON_MONTH_IDS = new Set(['langUk', 'langPl', 'themeSwitch', 'email', 'password', 'deletePassword', 'profBaseSalary', 'profUnder26', 'profPpk', 'profExtraDeduction', 'profileName', 'backupFile']);
const MIN_WAGE_ID = 'minWage';       // поля «Параметрів» minWage2028… створюються за потреби
const isMonthField = el => !NON_MONTH_IDS.has(el.id) && !el.id.startsWith(MIN_WAGE_ID);

const AUTH_ERR = {
  'auth/invalid-credential': 'errInvalidCred', 'auth/wrong-password': 'errInvalidCred', 'auth/user-not-found': 'errInvalidCred',
  'auth/invalid-email': 'errInvalidEmail', 'auth/missing-password': 'errWeakPwd', 'auth/weak-password': 'errWeakPwd',
  'auth/email-already-in-use': 'errEmailInUse', 'auth/network-request-failed': 'errNetwork', 'auth/too-many-requests': 'errTooMany'
};
const CLOUD_ERR = { 'permission-denied': 'errPermission', 'unauthenticated': 'errPermission', 'unavailable': 'errNetwork', 'resource-exhausted': 'errTooMany' };
function authMsg(e) {
  const code = e && e.code;
  const k = AUTH_ERR[code] || CLOUD_ERR[code];
  if (!k) console.warn('Помилка хмари:', e);   // сирий текст помилки — лише в консоль, не користувачу
  return dict[currentLang][k || 'errUnknown'];
}

let currentLang = localStorage.getItem('lang') || (navigator.language && navigator.language.toLowerCase().startsWith('pl') ? 'pl' : 'uk');
/* fullFeatures — усі функції (відпустка, L4, донорство, поважна відсутність, поріг PIT, статистика з порогом):
   тепер і для локального профілю, і для акаунта. Саме його отримує compute() як isPremium. */
let fullFeatures = true;
let currentActivePage = 1;
let requestCounter = 0;
let monthsCollectionCache = null;
let profileGen = 0;          // росте щоразу, коли показуємо інший профіль чи інший стан його сесії: застарілі відповіді відкидаються
let loadedUid = null;        // uid, для якого місяць уже завантажено (без цього «Зберегти місяць» не пише в хмару)
const DEFAULT_PROFILE = () => ({ baseSalary: 5750, under26: 'no', ppk: 'no', insurance: 'yes' });   // коли збережених налаштувань немає
/* Форма нового профілю («+» і перший запуск): відрахування явно 0. Старі записи без extraDeduction рахує deductionOf(). */
const NEW_PROFILE = () => ({ ...DEFAULT_PROFILE(), insurance: 'no', extraDeduction: 0 });
let userProfile = DEFAULT_PROFILE();
window.cachedL4DailyRate = null;

/* ПРОФІЛІ (js/profiles.js). Локальний профіль — дані в його сховищі; підключений (cloud) — хмара його акаунта з копією monthcache.
   Перший запуск (на пристрої немає ні локальних даних, ні слідів акаунта): екран «Вітаємо!» без нижнього меню. Доки профіль
   не створено, profiles_v1 не записується (список лише в пам'яті), тож закритий до створення застосунок покаже екран знову. */
let firstRun = isFirstRun(localStorage);
const MEMORY_PROFILES = () => ({ active: DEFAULT_ID, list: [{ id: DEFAULT_ID, name: '', createdAt: '', autoName: true }] });
const recoveredName = n => dict[currentLang].profileRecovered.replace('{n}', n);
let profiles = firstRun ? MEMORY_PROFILES() : ensureProfiles(localStorage, new Date(), recoveredName);
/* Показувана назва: автоматична («Мій профіль» / «Mój profil») — мовою інтерфейсу, тож змінюється разом із мовою. */
const profileLabel = p => displayName(p, dict[currentLang].profileDefaultName);
const guestStore = () => profileStorage(localStorage, profiles.active);
const GUEST_PROFILE_KEY = 'user_profile_guest';
const guestMonthKey = monthVal => `guest_month_${monthVal}`;

/* ПРОФІЛЬ ТА МЕНЮ ПРИВ'ЯЗКА ДО АКАУНТУ */

const parseSettings = raw => { try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : null; } catch (e) { return null; } };
const accountProfileKey = uid => `user_profile_${uid}`;
const accountProfileRef = (c) => doc(dbOf(c), "users", c.uid, "profile", "userProfile");
/* Налаштування з документа профілю акаунта — без запису згоди; null, якщо їх там немає (документ може містити лише згоду). */
function settingsOf(snap) {
  if (!snap.exists()) return null;
  const { healthConsent, ...settings } = snap.data();
  return Object.keys(settings).length ? settings : null;
}

async function loadProfile() {
  const gen = profileGen, c = activeCloud();
  let next = DEFAULT_PROFILE();
  if (c) {
    const key = accountProfileKey(c.uid);
    const fromCopy = () => { const saved = parseSettings(localStorage.getItem(key)); if (saved) next = { ...next, ...saved }; return saved; };
    if (liveUser(c) && navigator.onLine !== false) {      // без мережі Firestore відповідає не одразу — беремо копію
      try {
        const snap = await getDoc(accountProfileRef(c));
        if (gen !== profileGen) return;
        const saved = settingsOf(snap);
        if (saved) {
          next = { ...next, ...saved };
          localStorage.setItem(key, JSON.stringify(next));
        } else if (!fromCopy()) next = NEW_PROFILE();     // у хмарі профілю ще немає й копії теж — як новий: відрахування 0
      } catch (e) { if (gen !== profileGen) return; fromCopy(); }
    } else fromCopy();
  } else {
    const saved = parseSettings(guestStore().getItem(GUEST_PROFILE_KEY));   // налаштування активного локального профілю
    if (saved) next = { ...next, ...saved };
  }
  userProfile = next;
  fillProfileForm(firstRun ? NEW_PROFILE() : userProfile);
}

/* Плитки налаштувань («Профіль» і перший запуск): ставка, відрахування, вік до 26, PPK. */
function fillProfileForm(p) {
  document.getElementById('profBaseSalary').value = p.baseSalary;
  setSwitch('profUnder26', p.under26 === 'yes');
  setSwitch('profPpk', p.ppk === 'yes');
  showProfileDeduction(p);
}

/* Повзунок (<button role="switch">): стан — aria-checked; у профілі зберігається 'yes' / 'no', як раніше вибір «Так / Ні». */
const switchOn = id => document.getElementById(id).getAttribute('aria-checked') === 'true';
const switchValue = id => (switchOn(id) ? 'yes' : 'no');
const SWITCH_STATE_IDS = { profUnder26: 'profUnder26State', profPpk: 'profPpkState' };
function setSwitch(id, on) {
  document.getElementById(id).setAttribute('aria-checked', String(!!on));
  if (SWITCH_STATE_IDS[id]) document.getElementById(SWITCH_STATE_IDS[id]).textContent = on ? dict[currentLang].yes : dict[currentLang].no;
}
for (const id of Object.keys(SWITCH_STATE_IDS)) document.getElementById(id).addEventListener('click', () => setSwitch(id, !switchOn(id)));

/* Поле профілю з комою, як пишуть суми в UA/PL; старий профіль показує суму, яку для нього рахує deductionOf(). */
function showProfileDeduction(p = userProfile) {
  document.getElementById('profExtraDeduction').value = formatAmount(deductionOf(p));
  showDeductionError(null);
}

/* Помилка під полем відрахування: null, 'invalid' або 'tooBig' (checkDeduction). */
let deductionError = null;
function showDeductionError(error) {
  deductionError = error;
  const el = document.getElementById('profExtraDeductionError');
  el.classList.toggle('hidden', !error);
  el.innerText = error === 'tooBig' ? dict[currentLang].errDeductionMax : error ? dict[currentLang].errDeduction : '';
}
/* Вихід із поля: правильна сума — одразу «35,20»; неправильна — повідомлення, а введений текст лишається. */
function settleDeduction() {
  const input = document.getElementById('profExtraDeduction');
  const checked = checkDeduction(input.value);
  showDeductionError(checked.error);
  if (checked.ok) input.value = formatAmount(checked.value);
}
document.getElementById('profExtraDeduction').addEventListener('change', settleDeduction);
// Під час введення лише прибираємо чи уточнюємо вже показане повідомлення; нове з'являється після виходу з поля.
document.getElementById('profExtraDeduction').addEventListener('input', () => {
  if (deductionError) showDeductionError(checkDeduction(document.getElementById('profExtraDeduction').value).error);
});

/* «Зберегти» на вкладці «Профіль»: назва й налаштування разом.
   Звичайний режим — перейменування (якщо назву змінили) і налаштування активного профілю; «+» — новий профіль, що одразу стає
   активним; перший запуск — перший профіль. Помилка назви чи суми відрахування — нічого не зберігається. */
async function saveProfileForm() {
  const deduction = checkDeduction(document.getElementById('profExtraDeduction').value);
  showDeductionError(deduction.error);
  const kind = profileEdit ? profileEdit.kind : 'edit';
  const nameText = document.getElementById('profileName').value;
  const name = checkName(profiles, nameText, kind === 'add' ? null : profiles.active);
  showProfileNameError(name.ok ? null : name.error === 'duplicate' ? 'duplicate' : 'length');
  if (!deduction.ok || !name.ok) return;                          // з помилкою нічого не зберігається
  const settings = { ...(kind === 'edit' ? userProfile : {}), ...settingsFromForm(deduction.value) };
  if (kind === 'first') return createFirstProfile(nameText, settings);
  if (kind === 'add') return createAnotherProfile(nameText, settings);
  const renamed = renameProfile(localStorage, profiles.active, nameText);
  if (renamed.ok) {
    profiles = renamed.state; renderProfiles(); renderCloud();
    document.getElementById('profileName').value = profileLabel(activeProfile(profiles));   // збережена назва (без пробілів по краях)
  }
  userProfile = settings;
  showProfileDeduction();
  const c = activeCloud(), gen = profileGen;
  if (c) localStorage.setItem(accountProfileKey(c.uid), JSON.stringify(userProfile));
  else guestStore().setItem(GUEST_PROFILE_KEY, JSON.stringify(userProfile));
  let profileCloudFailed = false;
  if (c) {
    if (!liveUser(c)) profileCloudFailed = true;
    else if ((await consentState(c)) !== 'yes') {                              // без згоди в хмару не пишемо
      profileCloudFailed = true;
      if (consentNeeded(c)) openCloudSheet();
    } else try { await withTimeout(setDoc(accountProfileRef(c), userProfile, { merge: true }), SAVE_TIMEOUT_MS()); } catch (e) { profileCloudFailed = true; }
  }
  if (gen !== profileGen) return;
  const monthVal = document.getElementById('monthSelect').value;
  const savedMonth = c ? !!(monthsCollectionCache?.some(d => d.id === monthVal) || loadMonthCache(localStorage, c.uid, monthVal)) : !!guestStore().getItem(guestMonthKey(monthVal));
  if (!savedMonth) {
    applyProfileToMain();
  }
  await updateYtdCache(monthVal);        // вік до 26 років змінює, чи діє поріг
  calculateSalary();
  showToast(profileCloudFailed ? dict[currentLang].toastProfLocalOnly : dict[currentLang].toastProfOk);
}

/* Значення плиток у полях профілю (той самий формат, що й раніше). */
function settingsFromForm(extraDeduction) {
  const profBase = parseFloat(document.getElementById('profBaseSalary').value);
  return {
    baseSalary: isNaN(profBase) ? 5750 : profBase,
    under26: switchValue('profUnder26'),
    ppk: switchValue('profPpk'),
    extraDeduction,
    insurance: extraDeduction > 0 ? 'yes' : 'no'           // це поле читає веб-версія
  };
}

document.getElementById('btn-save-profile').addEventListener('click', saveProfileForm);

function applyProfileToMain() {
  document.getElementById('baseSalary').value = userProfile.baseSalary;
}

window.setLang = function(lang) {
  currentLang = lang; localStorage.setItem('lang', lang); document.documentElement.lang = lang;
  const t = dict[lang];
  document.querySelectorAll('[data-i18n]').forEach(el => { const v = t[el.dataset.i18n]; if (v) el.textContent = el.hasAttribute('data-nocolon') ? v.replace(/:\s*$/, '') : v; });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => { const v = t[el.dataset.i18nPh]; if (v) el.placeholder = v; });
  document.querySelectorAll('[data-i18n-aria]').forEach(el => { const v = t[el.dataset.i18nAria]; if (v) el.setAttribute('aria-label', v); });
  // «Параметри» → «Вигляд»: сегментний перемикач UA | PL
  document.getElementById('langUk').setAttribute('aria-pressed', String(lang === 'uk'));
  document.getElementById('langPl').setAttribute('aria-pressed', String(lang === 'pl'));
  document.title = t.appTitle;
  showDeductionError(deductionError);
  showProfileNameError(profileNameError);
  for (const id of Object.keys(SWITCH_STATE_IDS)) setSwitch(id, switchOn(id));      // «Так» / «Ні» під повзунками
  showPassword(document.getElementById('password').type === 'text');
  renderAppVersion(); renderKnownEmails(); renderProfiles(); renderAuthMode(); renderCloud(); initMonths(); renderMinWageSettings(); calculateSalary(); refreshPeriod(); paintStats();
};

/* «ПАРАМЕТРИ», унизу: «Версія 1.19.1» (у шапці версії немає — там місце для назви застосунку й профілю). */
function renderAppVersion() {
  const el = document.getElementById('appVersion');
  el.textContent = globalThis.APP_VERSION ? dict[currentLang].appVersionLabel.replace('{v}', globalThis.APP_VERSION) : '';
}

/* «ПАРАМЕТРИ»: мінімалка вручну для років календаря без офіційної суми й для всіх років зі збереженою сумою. */
function renderMinWageSettings() {
  const saved = readUserMinWages(localStorage);
  const { years, missing, fields } = minWageYears(monthList(statsNow()).map(m => m.id), saved);
  document.getElementById('minWageFields').replaceChildren(...fields.map(year => minWageField(year, saved[year])));
  const allKnown = document.getElementById('minWageAllKnown');
  allKnown.classList.toggle('hidden', missing.length > 0);
  allKnown.innerText = missing.length ? '' : dict[currentLang].minWageAllKnown.replace('{years}', years.join(', '));
}

const showWage = v => (v === undefined || v === null ? '' : formatAmount(v));

function minWageField(year, value) {
  const make = (tag, className) => { const el = document.createElement(tag); el.className = className; return el; };
  const box = make('div', ''), field = make('div', 'field'), lab = make('div', 'lab'), ctl = make('div', 'ctl');
  const label = make('label', ''), input = make('input', ''), error = make('p', 'field-error hidden');
  input.id = MIN_WAGE_ID + year; input.type = 'text';
  input.setAttribute('inputmode', 'decimal'); input.setAttribute('autocomplete', 'off');
  input.setAttribute('data-clear-on-focus', '');
  input.value = showWage(value);
  label.setAttribute('for', input.id);
  label.textContent = dict[currentLang].minWageField.replace('{year}', year);
  input.addEventListener('change', () => changeMinWage(year, input, error));
  input.addEventListener('input', () => { if (parseMinWage(input.value).ok) showMinWageError(error, true); });
  // Дотик очистив поле, тож після «ввів і стер» браузер не бачить зміни (події change не буде) — видаляємо тут.
  input.addEventListener('blur', () => { if (input.dataset.edited && input.value === '') return changeMinWage(year, input, error); });
  lab.appendChild(label); ctl.appendChild(input);
  field.appendChild(lab); field.appendChild(ctl);
  box.appendChild(field); box.appendChild(error);
  return box;
}

function showMinWageError(error, ok) {
  error.className = ok ? 'field-error hidden' : 'field-error';
  error.textContent = ok ? '' : dict[currentLang].errMinWage;
}

async function changeMinWage(year, input, error) {
  const parsed = parseMinWage(input.value);
  showMinWageError(error, parsed.ok);
  if (!parsed.ok) return;                              // неправильне не зберігається — діє попередня сума
  setUserMinWages(saveUserMinWage(localStorage, year, parsed.value));
  input.value = showWage(parsed.value);
  // мінімалка входить у brutto, тож і в накопичену базу PIT та середнє для L4
  const monthVal = document.getElementById('monthSelect').value;
  await updateL4Cache(monthVal); await updateYtdCache(monthVal);
  calculateSalary();
}

window.setTheme = function(theme) {
  document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : '');
  localStorage.setItem('theme', theme);
  document.getElementById('themeSwitch').setAttribute('aria-checked', String(theme === 'dark'));      // «Параметри» → «Темна тема»
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = theme === 'dark' ? '#0a0e16' : '#f2f4f8';
};

const VIEW_IDS = ['page1', 'page2', 'viewStats', 'viewProfile', 'viewSettings'];
window.switchPage = function(page) {
  currentActivePage = page;
  VIEW_IDS.forEach((id, i) => document.getElementById(id).classList.toggle('active', i + 1 === page));
  document.querySelectorAll('.tab').forEach(b => { if (Number(b.dataset.page) === page) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  if (page === 3) renderStats().catch(e => console.warn('Статистика:', e));     // дані читаємо щоразу при відкритті вкладки «Статистика»
};

function refreshPeriod() {
  const s = document.getElementById('monthSelect'), o = s.options[s.selectedIndex];
  document.getElementById('detailsPeriod').textContent = o ? o.text : '';
}

function updateVisibility() {
  const overtimeVal = Math.max(0, parseFloat(document.getElementById('overtimeDays').value) || 0);
  document.getElementById('overtimeSubGroup').classList.toggle('hidden', overtimeVal <= 0);
  const vacDays = Math.max(0, parseInt(document.getElementById('vacationDays').value) || 0);
  document.getElementById('urlopBonusGroup').classList.toggle('hidden', vacDays <= 0);
  const bloodDays = Math.max(0, parseInt(document.getElementById('bloodDonationDays').value) || 0);
  document.getElementById('bloodBonusGroup').classList.toggle('hidden', bloodDays <= 0);
  const l4Days = Math.max(0, parseInt(document.getElementById('l4Days').value) || 0);
  document.getElementById('l4MissedGroup').classList.toggle('hidden', l4Days <= 0);
  const clear = (hide, ids) => hide && ids.forEach(id => { document.getElementById(id).value = ''; });
  clear(overtimeVal <= 0, ['overtimeMorningShifts', 'overtimeNightShifts']);
  clear(vacDays <= 0, ['urlopBonus']);
  if (vacDays <= 0) closeUrlopHint();
  clear(bloodDays <= 0, ['bloodBonus']);
  clear(l4Days <= 0, ['l4MissedShifts']);
  // Перехід у наступний місяць можливий лише за наявності нічної зміни. Позначку не знімаємо (поле могли
  // тимчасово стерти під час редагування) — неактивна просто не враховується й не зберігається.
  const nights = ['nightShifts', 'overtimeNightShifts'].reduce((s, id) => s + Math.max(0, parseInt(document.getElementById(id).value) || 0), 0);
  document.getElementById('nightCarryOut').disabled = nights < 1;
}

/* Пояснення до відпускних («ℹ»): саме розгортається лише тоді, коли дні відпустки вводять уперше на цьому пристрої. */
const URLOP_HINT_SEEN_KEY = 'hint_urlop_seen';
function closeUrlopHint() { document.getElementById('urlopHint').open = false; }
function revealUrlopHintOnce() {
  if (!(parseInt(document.getElementById('vacationDays').value) > 0) || localStorage.getItem(URLOP_HINT_SEEN_KEY)) return;
  document.getElementById('urlopHint').open = true;
  localStorage.setItem(URLOP_HINT_SEEN_KEY, '1');
}

/* Повзунки переходу нічної зміни: у даних місяця це true/false (в інших полів — рядок value). Кнопки не входять у
   querySelectorAll('input, select') і не дають подій input/change, тож їх обробляємо явно. */
const CARRY_IDS = new Set(['nightCarryOut', 'nightCarryIn']);
const isCarryOn = id => switchOn(id) && !document.getElementById(id).disabled;

function collectMonthData(data = {}) {
  document.querySelectorAll('input, select').forEach(el => {
    if (isMonthField(el) && el.id !== BONUS_SELECT_ID && !CARRY_IDS.has(el.id)) data[el.id] = el.value;
  });
  for (const id of CARRY_IDS) data[id] = isCarryOn(id);
  data.bonusTotalPct = selectedBonusPct();
  return data;
}

/* ПРЕМІЯ. Форма має один вибір (обраний відсоток; у записі місяця — число bonusTotalPct).
   legacyBonus ≠ null — відкрито старий місяць (без bonusTotalPct), який ще не змінювали: він рахується двома
   старими відсотками, як раніше. Перша зміна місяця або збереження переводить його на вибраний відсоток. */
const BONUS_SELECT_ID = 'bonusTotalPctSelect';
const LEGACY_BONUS_FIELDS = ['presencePctSelect', 'bonusPctSelect'];
let legacyBonus = null;      // { quality, presence }

const selectedBonusPct = () => parseFloat(document.getElementById(BONUS_SELECT_ID).value) || 0;
const showBonusHint = on => document.getElementById('bonusConvertedHint').classList.toggle('hidden', !on);

function setBonusForm(selected) {
  legacyBonus = null;
  document.getElementById(BONUS_SELECT_ID).value = String(selected);
  showBonusHint(false);
}

/* Старий запис: відсотки читаються з тими самими значеннями за замовчуванням, що й раніше; у вибір
   ставиться їхня сума плюс зменшення за L4 цього місяця (не більше 15). */
function openLegacyBonus(d) {
  const l4 = parseInt(d.l4Days) || 0;
  const quality = d.bonusPctSelect === undefined ? 10 : (parseFloat(d.bonusPctSelect) || 0);
  const presence = d.presencePctSelect === undefined ? (l4 > 0 ? (l4 <= 2 ? 2.5 : 0) : 5) : (parseFloat(d.presencePctSelect) || 0);
  const selected = Math.min(15, quality + presence + l4BonusCut(l4));
  setBonusForm(selected);
  legacyBonus = { quality, presence };
  showBonusHint(effectiveBonusPct(selected, l4) !== quality + presence);
}

/* Користувач змінює місяць: далі рахуємо за вибраним відсотком. Підказка зникає, коли відсоток вибрали самі. */
function leaveLegacyBonus(changedId) {
  legacyBonus = null;
  if (changedId === BONUS_SELECT_ID) showBonusHint(false);
}

/* Старі поля вже збереженого запису переносимо в нову копію (їх читає веб-версія); у нові записи не додаємо. */
function keptLegacyBonusFields(prev) {
  return Object.fromEntries(LEGACY_BONUS_FIELDS.filter(k => prev && prev[k] !== undefined).map(k => [k, prev[k]]));
}

function setCarryIn(on, auto = false) {
  setSwitch('nightCarryIn', on);
  document.getElementById('nightCarryInHint').classList.toggle('hidden', !auto);
}

/* Дані збереженого місяця акаунта: з хмари, а якщо там немає (чи немає мережі) — з локальної копії. */
async function savedCloudMonth(uid, id) {
  return (await getCachedMonths()).find(d => d.id === id)?.data || loadMonthCache(localStorage, uid, id)?.data;
}

/* Позначку переходу поставили, коли наступний місяць уже збережений без «+6 год»: підказуємо, сам місяць не змінюємо. */
const needsNextCarryIn = (data, next) => data.nightCarryOut === true && !!next && next.nightCarryIn !== true;

/* Цю підказку показуємо не частіше разу для пари місяців за сеанс роботи застосунку: true — показати зараз. */
const carryInWarned = new Set();
function takeNextCarryInWarning(monthVal, data, next) {
  const pair = `${monthVal}>${shiftMonthId(monthVal, -1)}`;
  if (!needsNextCarryIn(data, next) || carryInWarned.has(pair)) return false;
  carryInWarned.add(pair);
  return true;
}

/* Лише для ще не збереженого місяця: попередній місяць закінчився нічною зміною → вмикаємо «+6 год». */
function autoNightCarryIn(prevData) {
  if (prevData && prevData.nightCarryOut === true) setCarryIn(true, true);
}

const SCHED_IDS = ['morningShifts', 'afternoonShifts', 'nightShifts', 'vacationDays', 'bloodDonationDays', 'l4MissedShifts'];
function syncSchedule() {
  const m = Math.max(0, parseInt(document.getElementById('morningShifts').value) || 0);
  const a = Math.max(0, parseInt(document.getElementById('afternoonShifts').value) || 0);
  const n = Math.max(0, parseInt(document.getElementById('nightShifts').value) || 0);
  const vac = Math.max(0, parseInt(document.getElementById('vacationDays').value) || 0);
  const blood = Math.max(0, parseInt(document.getElementById('bloodDonationDays').value) || 0);
  const l4Missed = Math.max(0, parseInt(document.getElementById('l4MissedShifts').value) || 0);
  const mStr = document.getElementById('morningShifts').value;
  const aStr = document.getElementById('afternoonShifts').value;
  const nStr = document.getElementById('nightShifts').value;
  const vacStr = document.getElementById('vacationDays').value;
  const bloodStr = document.getElementById('bloodDonationDays').value;
  const l4mStr = document.getElementById('l4MissedShifts').value;
  const schedInput = document.getElementById('scheduleDays');
  const stateDays = stateDaysFor(document.getElementById('monthSelect').value);
  if (mStr !== '' || aStr !== '' || nStr !== '' || vacStr !== '' || bloodStr !== '' || l4mStr !== '') {
    let autoSched = m + a + n + vac + blood + l4Missed;
    schedInput.value = autoSched > 0 ? autoSched : stateDays;
  } else {
    schedInput.value = stateDays;
  }
}

/* ДЖЕРЕЛО ЗАПИСІВ МІСЯЦІВ ({ 'YYYY-MM': дані }) для порога PIT, ставки L4, «Сер. за 1 дн.», статистики, переходу нічної зміни.
   Локальний профіль — його збережені місяці (readGuestRecords на сховищі активного профілю).
   Акаунт — хмара; cached: місяці, яких бракує в хмарі (масив id або 'all' — усі локальні копії), доповнюються копіями. */
const localRecords = () => readGuestRecords(guestStore());
async function sourceRecords({ cached = [] } = {}) {
  const uid = cloudUid();
  if (!uid) return localRecords();
  const records = {};
  (await getCachedMonths()).forEach(d => { records[d.id] = d.data; });
  for (const id of cached === 'all' ? listMonthCache(localStorage, uid) : cached) {     // хмара недоступна/неповна — доповнюємо локальними копіями
    if (!records[id]) { const c = loadMonthCache(localStorage, uid, id); if (c) records[id] = c.data; }
  }
  return records;
}

/* read = getDocsFromServer — коли потрібні саме всі дані з сервера (getDocs без зв'язку може віддати неповний кеш SDK). */
async function readCloudMonths(c, read = getDocs) {
  const snaps = await read(collection(dbOf(c), "users", c.uid, "months"));
  const docs = []; snaps.forEach(docSnap => docs.push({ id: docSnap.id, data: docSnap.data() }));
  return docs;
}

async function getCachedMonths() {
  if (monthsCollectionCache) return monthsCollectionCache;
  const c = activeCloud(), gen = profileGen;
  if (!liveUser(c) || navigator.onLine === false) return [];   // без мережі порожню відповідь кешу SDK не запам'ятовуємо
  try {
    const docs = await readCloudMonths(c);
    if (gen !== profileGen) return [];
    monthsCollectionCache = docs; return docs;
  } catch (e) { return []; }
}

/* Показати активний профіль з його джерела даних: після старту, перемикання, підключення, виходу й змін сесії. */
async function showActiveProfile() {
  const gen = ++profileGen;
  requestCounter++; monthsCollectionCache = null; loadedUid = null;
  const c = activeCloud();
  syncState = c ? 'pending' : null; lastSyncAt = 0;
  window.cachedL4DailyRate = null; ytdState = { monthVal: '', prev: 0, found: 0, expected: 0 };
  document.getElementById('app-body').classList.toggle('is-logged-in', !!c);
  document.getElementById('app-body').classList.toggle('full-features', fullFeatures);
  document.querySelectorAll('[data-cloud-only]').forEach(el => el.classList.toggle('hidden', !c));
  if (c) subscribe(c.appName);
  if (gen !== profileGen) return;                      // підписка одразу повідомила стан сесії й уже показала профіль
  if (!c || sessionExpired(c)) showLoginScreen(c);
  if (c) clearInputs();                                // поля попереднього профілю не мають потрапити в цей акаунт
  renderProfiles(); renderCloud();
  await loadProfile();
  if (gen !== profileGen) return;
  if (c) await loadCloudData(); else await loadLocalData();
  if (gen !== profileGen) return;
  calculateSalary();
  resetStatsView();
  checkConsent();                                      // без очікування: відповідь сервера може прийти пізніше
}

/* Інше джерело даних (вхід, вихід, інший профіль) — вибір періоду статистики починаємо заново. */
function resetStatsView() {
  statsLast = null; statsPeriod = DEFAULT_PERIOD(); statsPick = null;
  if (currentActivePage === 3) renderStats({ reset: true }).catch(e => console.warn('Статистика:', e));
}

function fillFrom(d) {
  clearInputs();
  document.querySelectorAll('input, select').forEach(el => {
    if (isMonthField(el) && !CARRY_IDS.has(el.id) && d[el.id] !== undefined) {
      el.value = d[el.id];
    }
  });
  setSwitch('nightCarryOut', d.nightCarryOut === true);
  setCarryIn(d.nightCarryIn === true);
  if (hasBonusTotal(d)) setBonusForm(d.bonusTotalPct); else openLegacyBonus(d);
}

/* НЕЗБЕРЕЖЕНІ ЗМІНИ МІСЯЦЯ підключеного профілю (локальний зберігається одразу). editRev росте від кожної зміни поля
   місяця користувачем; завантаження полів (clearInputs) і вибір іншого місяця відкидають зміни. */
let editRev = 0, savedRev = 0;
const markMonthEdited = () => { editRev++; };
function discardMonthEdits() { savedRev = editRev; }
const monthDirty = () => !!activeCloud() && editRev !== savedRev;

/* Запис місяця в хмару — для кнопки «Зберегти місяць» і для збереження перед перемиканням профілю й виходом.
   → { ok: true, c, monthVal, data } або { ok: false, message (для кнопки), reason (для «не перемкнуто»), noLink — немає зв'язку }. */
async function saveMonth() {
  const t = dict[currentLang], c = activeCloud();
  const failed = (message, reason = message, noLink = false) => ({ ok: false, message, reason, noLink });
  const monthVal = document.getElementById('monthSelect').value;
  if (!monthVal) return failed(t.toastSelectMonth);
  if (navigator.onLine === false) { markSync(false, c.uid); return failed(t.toastSaveOffline, t.errNetwork, true); }   // setDoc без мережі висить без відповіді
  if (!liveUser(c)) {
    if (sessionExpired(c)) return failed(t.cloudExpired.replace('{email}', c.email).replace('{name}', profileLabel(activeProfile(profiles))));
    markSync(false, c.uid); return failed(t.toastSaveOffline, t.errNetwork, true);
  }
  if (loadedUid !== c.uid) return failed(t.toastStillLoading);
  const saveBtns = document.querySelectorAll('[data-sync-up]');
  saveBtns.forEach(b => { b.disabled = true; });
  let rev, data;
  try {
    // згоду могли відкликати з іншого пристрою — перед кожним записом питаємо сервер
    const consent = await consentState(c);
    if (cloudUid() !== c.uid || loadedUid !== c.uid || document.getElementById('monthSelect').value !== monthVal) return failed(t.toastStillLoading);
    if (consent === 'no') { openCloudSheet(); return failed(t.toastSaveNoConsent, t.consentReason); }
    if (consent !== 'yes') { markSync(false, c.uid); return failed(t.toastSaveOffline, t.errNetwork, true); }
    rev = editRev; data = collectMonthData({ updatedAt: new Date().toISOString() });
    await withTimeout(setDoc(doc(dbOf(c), "users", c.uid, "months", monthVal), data, { merge: true }), SAVE_TIMEOUT_MS());
    const kept = keptLegacyBonusFields(loadMonthCache(localStorage, c.uid, monthVal)?.data);   // у хмарі їх лишає merge
    saveMonthCache(localStorage, c.uid, monthVal, { ...kept, ...data });
    savedRev = Math.max(savedRev, rev);                // змінене під час запису лишається незбереженим
    if (cloudUid() === c.uid) {                        // поки зберігали, не відкрили інший профіль
      if (legacyBonus && document.getElementById('monthSelect').value === monthVal) { setBonusForm(data.bonusTotalPct); calculateSalary(); }
      monthsCollectionCache = null; markSync(true, c.uid);
    }
    return { ok: true, c, monthVal, data };
  } catch (error) {
    // таймаут = немає зв'язку з хмарою (запис міг бути в черзі Firestore, повторне збереження безпечне: merge)
    markSync(false, c.uid);
    if (error && error.message === 'timeout') return failed(t.toastSaveOffline, t.errNetwork, true);
    return failed(t.toastSaveErr + authMsg(error), authMsg(error), cloudSilent(error));
  }
  finally { saveBtns.forEach(b => { b.disabled = false; }); }
}

/* Після запису: наступний місяць уже збережений без «+6 год» → підказка (разом із повідомленням про збереження).
   → false, якщо поки читали, відкрили інший профіль. */
async function warnCloudNextCarryIn({ c, monthVal, data }, savedText) {
  if (cloudUid() !== c.uid) return false;
  const next = await withTimeout(savedCloudMonth(c.uid, shiftMonthId(monthVal, -1)), SAVE_TIMEOUT_MS()).catch(() => null);
  if (cloudUid() !== c.uid) return false;
  if (takeNextCarryInWarning(monthVal, data, next)) showToast(savedText + '\n' + dict[currentLang].toastNextCarryIn, 8000);
  return true;
}

async function handleSyncUp() {
  if (!activeCloud()) return;
  const saved = await saveMonth();
  if (!saved.ok) return showToast(saved.message);
  showToast(dict[currentLang].toastSaveCloud);
  if (await warnCloudNextCarryIn(saved, dict[currentLang].toastSaveCloud)) await updateL4Cache(saved.monthVal);
}

document.querySelectorAll('[data-sync-up]').forEach(b => b.addEventListener('click', handleSyncUp));

/* ВХІД І ПІДКЛЮЧЕННЯ ПРОФІЛЮ. Поля стоять у формі з autocomplete — так їх бачать менеджери паролів. Форма нікуди не
   відправляється (preventDefault; CSP: form-action 'none'). Пароль застосунок не зберігає; запам'ятовуються лише адреси
   (js/emails.js). Вхід належить активному профілю: його екземпляр Firebase — p_<id> (або той, що вже записаний у cloud,
   коли сесію треба відновити). На першому запуску вхід створює профіль цього акаунта. */
let pending = null;              // підключення, що чекає вибору «місяці з телефону / лише хмарні»

async function authenticate(register, { fromSaved = false } = {}) {
  if (busyApp) return;
  if (!consentChecked()) return showToast(dict[currentLang].consentRequired, 6000);
  if (!(await initCloud())) return showToast(dict[currentLang].toastOffline);
  const email = document.getElementById('email').value, password = document.getElementById('password');
  const first = firstRun, profile = first ? null : activeProfile(profiles);
  const profileId = first ? DEFAULT_ID : profile.id;
  const existing = profile && profile.cloud;
  const appName = existing ? existing.appName : appNameFor(profileId);
  if (register) password.setAttribute('autocomplete', 'new-password');            // менеджер паролів сприймає його як новий пароль
  busyApp = appName;
  try {
    subscribe(appName);
    const { auth } = cloudApi.instance(appName);
    await (register ? createUserWithEmailAndPassword : signInWithEmailAndPassword)(auth, email, password.value);
    rememberEmail(localStorage, email); renderKnownEmails();
    const user = auth.currentUser;
    if (existing && user.uid !== existing.uid) {
      await signOut(auth);
      return showToast(dict[currentLang].errWrongAccount.replace('{email}', existing.email), 6000);
    }
    // Пароль, введений вручну, пропонуємо зберегти в менеджері паролів Android; взятий звідти — ні. Відповіді не чекаємо.
    if (!fromSaved) offerSaveLogin(user.email || normalizeEmail(email), password.value);
    if (register) showToast(dict[currentLang].toastRegOk);
    password.value = '';
    if (existing) {
      try { await writeConsent(existing); } catch (e) { showToast(dict[currentLang].consentSaveErr.replace('{reason}', () => cloudReason(e)), 6000); }
      busyApp = null; await showActiveProfile(); return;
    }
    await connectProfile({ profileId, appName, uid: user.uid, email: user.email || '', register, first });
  } catch (e) {
    showToast((register ? dict[currentLang].toastRegErr : dict[currentLang].toastLoginErr) + authMsg(e));
  } finally {
    password.setAttribute('autocomplete', 'current-password');
    if (!pending) busyApp = null;
  }
}

/* «Увійти зі збереженим паролем» (лише Android-застосунок, js/credentials.js): запис вибирають у вікні системи, далі —
   звичайний вхід із тими самими перевірками. Пароль після спроби в полі не лишається; скасування — без повідомлень. */
let pickingLogin = false;
async function loginWithSaved() {
  if (busyApp || pickingLogin) return;
  if (!consentChecked()) return showToast(dict[currentLang].consentRequired, 6000);
  const gen = profileGen;
  pickingLogin = true;
  try {
    const saved = await getSavedLogin();
    if (gen !== profileGen || !sheetOpen || authMode !== 'login' || saved.cancelled) return;   // поки вибирали, екран змінився
    if (saved.none) return showToast(dict[currentLang].toastNoSavedPwd);
    if (saved.error) return showToast(dict[currentLang].toastSavedPwdErr);
    const password = document.getElementById('password');
    document.getElementById('email').value = saved.id; password.value = saved.password;
    showPassword(false); renderKnownEmails();
    await authenticate(false, { fromSaved: true });
    password.value = '';
  } finally { pickingLogin = false; }
}
document.getElementById('btn-saved-login').addEventListener('click', loginWithSaved);

/* Налаштування локального профілю, які отримає акаунт. */
function localSettings(profileId, first) {
  const saved = first ? null : parseSettings(profileStorage(localStorage, profileId).getItem(GUEST_PROFILE_KEY));
  const p = first ? NEW_PROFILE() : { ...DEFAULT_PROFILE(), ...saved };
  return { baseSalary: p.baseSalary, under26: p.under26, ppk: p.ppk, insurance: p.insurance, extraDeduction: deductionOf(p) };
}

/* Вхід вдалий: перевіряємо, чи акаунт вільний, і вирішуємо, що робити з локальними місяцями. Нічого на телефоні не видаляється. */
async function connectProfile(job) {
  const { auth } = cloudApi.instance(job.appName);
  const other = profiles.list.find(p => p.id !== job.profileId && p.cloud && p.cloud.uid === job.uid);
  if (other) {
    await signOut(auth);
    return showToast(dict[currentLang].errTaken.replace('{name}', profileLabel(other)), 6000);
  }
  try {
    job.local = job.first ? {} : readGuestRecords(profileStorage(localStorage, job.profileId));
    await readAccountState(job);
  } catch (e) { return abortConnect(job, e, { reading: true }); }
  const localCount = Object.keys(job.local).length;
  if (localCount && job.remoteIds.size) {                       // місяці є і там, і там — питаємо в панелі
    if (profiles.active !== job.profileId) return signOut(auth);
    pending = job;
    openCloudSheet(); renderCloud();
    return;
  }
  const settings = job.register || (!job.first && (localCount > 0 || !job.hasRemoteProfile));
  await finishConnect(job, { upload: Object.keys(job.local), settings });
}

/* Що вже є в акаунті — від цього залежить, що писати в хмару, тому питаємо лише сервер: getDocs без зв'язку віддає
   порожній кеш SDK без помилки, і місяці з телефона перезаписали б хмарні. Сервер мовчить — помилка, нічого не пишемо. */
async function readAccountState(job) {
  const months = await withTimeout(readCloudMonths(job, getDocsFromServer), SAVE_TIMEOUT_MS());
  const settings = await withTimeout(getDocFromServer(accountProfileRef(job)), SAVE_TIMEOUT_MS());
  job.remoteIds = new Set(months.map(d => d.id));
  job.hasRemoteProfile = !!settingsOf(settings);
}
/* Немає відповіді хмари (таймаут чи «unavailable»), на відміну від відмови з поясненням (доступ, ліміт тощо). */
const cloudSilent = e => !!e && (e.message === 'timeout' || e.code === 'unavailable');

async function abortConnect(job, error, { reading = false } = {}) {
  pending = null;
  try { await signOut(cloudApi.instance(job.appName).auth); } catch (e) { /* сесія лишиться невикористаною */ }
  const t = dict[currentLang];
  showToast(reading && cloudSilent(error) ? t.errCloudSilent
    : t.toastConnectErr + (error && error.message === 'timeout' ? t.errNetwork : authMsg(error)), 6000);
  renderCloud();
}

/* Записує в хмару вибрані місяці (upload) і, за потреби, налаштування, потім позначає профіль підключеним. */
async function finishConnect(job, { upload, settings }) {
  const cloud = { uid: job.uid, email: job.email, appName: job.appName };
  try {
    await writeConsent(cloud);                         // спершу згода, потім дані
    for (const id of upload.sort()) {
      const data = { ...job.local[id], updatedAt: job.local[id].updatedAt || new Date().toISOString() };
      await withTimeout(setDoc(doc(dbOf(cloud), "users", job.uid, "months", id), data, { merge: true }), SAVE_TIMEOUT_MS());
      saveMonthCache(localStorage, job.uid, id, data);
    }
    if (settings) {
      const value = localSettings(job.profileId, job.first);
      await withTimeout(setDoc(accountProfileRef(cloud), value, { merge: true }), SAVE_TIMEOUT_MS());
      localStorage.setItem(accountProfileKey(job.uid), JSON.stringify(value));
    }
  } catch (e) { return abortConnect(job, e); }
  const t = dict[currentLang];
  const r = job.first ? createCloudProfile(localStorage, cloud, t.cloudSuffix, t.secProfile) : setProfileCloud(localStorage, job.profileId, cloud);
  if (!r.ok) return abortConnect(job, r);
  pending = null; busyApp = null;
  profiles = r.state; profileEdit = null; profileDeleteId = null;
  setFirstRun(false);
  carryInWarned.clear();
  await showActiveProfile();
  if (upload.length) showToast(t.toastDataUploaded);
}

/* Вибір у панелі: «Додати місяці з телефону, яких немає в хмарі» (add) або «Залишити лише хмарні». */
let merging = false;
async function chooseMerge(add) {
  if (!pending || merging) return;
  const job = pending;
  merging = true;
  try {
    // поки вибирали, зв'язок міг зникнути, а місяці в акаунті — з'явитися: перед записом читаємо сервер ще раз
    try { await readAccountState(job); } catch (e) { await abortConnect(job, e, { reading: true }); return; }
    const upload = add ? Object.keys(job.local).filter(id => !job.remoteIds.has(id)) : [];
    await finishConnect(job, { upload, settings: !job.hasRemoteProfile });
  } finally { merging = false; if (!pending) busyApp = null; }
}
/* «Скасувати» чи закрита панель під час вибору: тимчасовий вхід знімається, профіль лишається локальним. */
async function cancelPending() {
  if (!pending || merging) return;
  const job = pending;
  pending = null;
  try { await signOut(cloudApi.instance(job.appName).auth); } catch (e) { /* сесія лишиться невикористаною */ }
  busyApp = null;
  renderCloud();
}
document.getElementById('btn-merge-add').addEventListener('click', () => chooseMerge(true));
document.getElementById('btn-merge-cloud').addEventListener('click', () => chooseMerge(false));
document.getElementById('btn-merge-cancel').addEventListener('click', cancelPending);

/* Панель хмари: перемикач «Вхід | Реєстрація». Відправлення форми (кнопка «Увійти», Enter) — дія вибраного режиму. */
let authMode = 'login';
document.getElementById('loginForm').addEventListener('submit', e => { e.preventDefault(); return authenticate(authMode === 'register'); });

function renderAuthMode() {
  const reg = authMode === 'register';
  document.getElementById('authModeLogin').setAttribute('aria-pressed', String(!reg));
  document.getElementById('authModeRegister').setAttribute('aria-pressed', String(reg));
  document.getElementById('btn-login').classList.toggle('hidden', reg);
  document.getElementById('btn-register').classList.toggle('hidden', !reg);
  document.getElementById('btn-reset-password').classList.toggle('hidden', reg);
  document.getElementById('btn-saved-login').classList.toggle('hidden', reg || !credentialsAvailable());
  renderConsentSwitch();
}
const setAuthMode = mode => { authMode = mode; renderAuthMode(); };
document.getElementById('authModeLogin').addEventListener('click', () => setAuthMode('login'));
document.getElementById('authModeRegister').addEventListener('click', () => setAuthMode('register'));

/* «Око» в полі пароля: показати / сховати введене (сам пароль нікуди не записується). */
function showPassword(on) {
  document.getElementById('password').type = on ? 'text' : 'password';
  const eye = document.getElementById('btn-pwd-eye');
  eye.setAttribute('aria-pressed', String(on));
  eye.setAttribute('aria-label', on ? dict[currentLang].ariaHidePwd : dict[currentLang].ariaShowPwd);
  eye.classList.toggle('on', on);
}
document.getElementById('btn-pwd-eye').addEventListener('click', () => showPassword(document.getElementById('password').type !== 'text'));

document.getElementById('btn-register').addEventListener('click', () => authenticate(true));

/* Форма входу (старт, перемикання профілю, вихід з акаунта): порожній пароль і адреса в полі — акаунта профілю, чия
   сесія завершилась, або остання успішна. */
function showLoginScreen(expired = null) {
  const [last] = readKnownEmails(localStorage);
  const email = expired ? expired.email : last;
  if (email) document.getElementById('email').value = email;
  document.getElementById('password').value = '';
  showPassword(false); setSwitch('healthConsent', false); setAuthMode('login');
  renderKnownEmails();
}

/* Чипи — усі запам'ятовані адреси, крім тієї, що зараз у полі (стерли поле — видно й останню, її теж можна забути). */
function renderKnownEmails() {
  const current = normalizeEmail(document.getElementById('email').value);
  const others = readKnownEmails(localStorage).filter(email => email !== current);
  document.getElementById('knownEmails').classList.toggle('hidden', others.length === 0);
  document.getElementById('knownEmailsList').replaceChildren(...others.map(emailChip));
}

function emailChip(email) {
  const make = (tag, className, text) => { const el = document.createElement(tag); el.className = className; el.textContent = text; return el; };
  const chip = make('div', 'mail-chip', ''), pick = make('button', 'mail-pick', email), forget = make('button', 'mail-forget', '×');
  pick.type = 'button'; forget.type = 'button';
  forget.setAttribute('aria-label', dict[currentLang].ariaForgetEmail);
  pick.addEventListener('click', () => {
    document.getElementById('email').value = email;
    renderKnownEmails();
    const password = document.getElementById('password');
    if (password.focus) password.focus();
  });
  forget.addEventListener('click', () => { forgetEmail(localStorage, email); renderKnownEmails(); });
  chip.appendChild(pick); chip.appendChild(forget);
  return chip;
}

document.getElementById('email').addEventListener('input', renderKnownEmails);

/* СКИДАННЯ ПАРОЛЯ: лист надсилає Firebase. Відповідь користувачу однакова, чи існує акаунт
   (не розкриваємо, які email зареєстровані); між запитами — пауза, щоб не засипати скриньку. */
let lastResetAt = 0;
document.getElementById('btn-reset-password').addEventListener('click', async () => {
  const emailEl = document.getElementById('email');
  const email = (emailEl.value || '').trim();
  if (!email) { showToast(dict[currentLang].toastResetNeedEmail); if (emailEl.focus) emailEl.focus(); return; }
  const wait = lastResetAt + (TEST.resetCooldownMs ?? 60000) - Date.now();
  if (wait > 0) return showToast(dict[currentLang].toastResetWait.replace('{n}', Math.ceil(wait / 1000)));
  if (!(await initCloud())) return showToast(dict[currentLang].toastOffline);
  const btn = document.getElementById('btn-reset-password');
  btn.disabled = true;
  try {
    const { auth } = cloudApi.instance(activeCloud()?.appName || appNameFor(profiles.active));
    auth.languageCode = currentLang;                 // лист приходить мовою інтерфейсу (шаблони UA/PL — у консолі Firebase)
    await sendPasswordResetEmail(auth, email);
    lastResetAt = Date.now(); showToast(dict[currentLang].toastResetSent, 6000);
  } catch (e) {
    if (e && e.code === 'auth/user-not-found') { lastResetAt = Date.now(); showToast(dict[currentLang].toastResetSent, 6000); }
    else showToast(dict[currentLang].toastResetErr + authMsg(e));
  } finally { btn.disabled = false; }
});

/* ВИХІД З АКАУНТА (активний профіль підключений) — лише з мережею й чинним сеансом. Спершу ВСІ місяці й налаштування
   акаунта копіюються з сервера в сховище цього профілю (місяць, що є локально, замінюється хмарним); не вдалось — виходу
   немає. Далі signOut лише його екземпляра, і профіль стає локальним. Інші профілі лишаються в своїх акаунтах; хмара не
   змінюється. */
async function copyAccountToProfile(profileId, c) {
  const months = await withTimeout(readCloudMonths(c, getDocsFromServer), SAVE_TIMEOUT_MS());
  const snap = await withTimeout(getDocFromServer(accountProfileRef(c)), SAVE_TIMEOUT_MS());
  // налаштувань у хмарі немає — ті, з якими профіль працював на цьому телефоні
  let settings = settingsOf(snap) || parseSettings(localStorage.getItem(accountProfileKey(c.uid)));
  if (!settings && profiles.active === profileId) settings = userProfile;
  const store = profileStorage(localStorage, profileId);
  for (const { id, data } of months) {
    if (!/^\d{4}-\d{2}$/.test(id)) continue;
    // Поля про здоров'я, яких у хмарному записі вже немає (їх видалило відкликання згоди), на телефоні лишаються.
    const old = parseSettings(store.getItem(guestMonthKey(id))) || {};
    const kept = Object.fromEntries(HEALTH_FIELDS.filter(f => !(f in data) && f in old).map(f => [f, old[f]]));
    store.setItem(guestMonthKey(id), JSON.stringify({ ...data, ...kept }));
  }
  if (settings) store.setItem(GUEST_PROFILE_KEY, JSON.stringify({ ...DEFAULT_PROFILE(), ...settings, extraDeduction: deductionOf(settings) }));
}

/* Копії акаунта на пристрої (налаштування й місяці) не мають лишатись після виходу. */
function forgetAccountCopies(uid) {
  localStorage.removeItem(accountProfileKey(uid));
  localStorage.removeItem(consentKey(uid));
  localStorage.removeItem(revokeKey(uid));
  consentMissing.delete(uid); consentPrompted.delete(uid);
  clearMonthCache(localStorage, uid);
}

/* Причина невдалого виходу — словами. */
function logoutReason(e) {
  if (e && e.name === 'QuotaExceededError') return dict[currentLang].errStorage;
  return authMsg(e);
}
let loggingOut = false;                  // триває копіювання перед виходом: кнопки неактивні
async function disconnectProfile() {
  const profile = activeProfile(profiles), c = profile.cloud;
  if (!c || busyApp || leaving) return;
  const refuse = reason => showToast(`${dict[currentLang].toastLogoutErr}: ${reason}`, 6000);
  if (navigator.onLine === false) return refuse(dict[currentLang].logoutNeedNet);
  if (!(await initCloud())) return refuse(dict[currentLang].errNetwork);
  subscribe(c.appName);
  if (!liveUser(c)) return refuse(sessionExpired(c) ? dict[currentLang].logoutNeedLogin : dict[currentLang].logoutConnecting);   // сеанс ще відновлюється
  // Незбережений місяць спершу записується в акаунт (тоді він потрапить і в копію); не вдалось — виходу немає.
  // Без згоди в акаунт писати не можна: незбережений місяць потрапляє лише в копію на телефоні.
  let phoneMonth = null;
  if (monthDirty()) {
    if ((await consentState(c)) === 'no') phoneMonth = unsavedMonth();
    else if (!(await saveBeforeLeaving({ blockedKey: 'toastLogoutBlocked' }))) return;
    if (busyApp || activeCloud()?.uid !== c.uid) return;
  }
  busyApp = c.appName; loggingOut = true; renderCloud();
  try {
    await copyAccountToProfile(profile.id, c);          // не вдалось скопіювати все — з акаунта не виходимо
    keepOnPhone(profile.id, phoneMonth);
    await signOut(cloudApi.instance(c.appName).auth);
    const r = setProfileCloud(localStorage, profile.id, null);
    if (r.ok) profiles = r.state;
    forgetAccountCopies(c.uid);
  } catch (e) {
    if (!cloudSilent(e)) return refuse(logoutReason(e));
    markSync(false, c.uid);
    return showToast(dict[currentLang].errCloudSilent, 6000);
  }
  finally { busyApp = null; loggingOut = false; renderCloud(); }
  await showActiveProfile();
}
document.getElementById('btn-logout').addEventListener('click', disconnectProfile);
document.getElementById('btn-detach').addEventListener('click', disconnectProfile);

/* ЗГОДА НА ДАНІ ПРО ЗДОРОВ'Я (art. 9 ust. 2 lit. a RODO: L4, донорство крові). Запис — поле healthConsent = { v, at }
   документа users/{uid}/profile/userProfile; копія на пристрої (health_consent_<uid>) — щоб не питати сервер щоразу.
   Без згоди в хмару нічого не пишеться. Вхід і реєстрація — лише з увімкненим повзунком; профіль, підключений раніше без
   згоди, показує панель «Потрібна згода». */
const CONSENT_VERSION = '2026-11-28';
const consentKey = uid => `health_consent_${uid}`;
const hasConsent = uid => !!localStorage.getItem(consentKey(uid));
/* Відкликання почалось (щось у хмарі вже могло видалитись), але не завершилось: записів немає, доки його не доведуть до
   кінця або не погодяться знову. */
const revokeKey = uid => `health_revoke_${uid}`;
const revokePending = uid => !!localStorage.getItem(revokeKey(uid));
const consentMissing = new Set();        // uid, для яких сервер відповів, що згоди немає
const consentPrompted = new Set();       // uid, для яких панель уже відкрилась сама
const consentNeeded = c => !!c && (revokePending(c.uid) || (consentMissing.has(c.uid) && !hasConsent(c.uid)));

/* → 'yes' | 'no' (сервер: згоди немає) | 'unknown' (запитати немає в кого). Копія на пристрої відповіді не замінює:
   згоду могли відкликати з іншого пристрою. */
async function consentState(c) {
  if (revokePending(c.uid)) return 'no';
  const before = localStorage.getItem(consentKey(c.uid));
  const known = () => (consentMissing.has(c.uid) ? 'no' : 'unknown');
  if (!liveUser(c) || navigator.onLine === false) return known();
  try {
    const snap = await withTimeout(getDocFromServer(accountProfileRef(c)), SAVE_TIMEOUT_MS());
    const given = snap.exists() ? snap.data().healthConsent : null;
    if (revokePending(c.uid)) return 'no';
    if (localStorage.getItem(consentKey(c.uid)) !== before && hasConsent(c.uid)) return 'yes';   // згоду дали, поки читали
    if (given && given.v) { localStorage.setItem(consentKey(c.uid), JSON.stringify(given)); consentMissing.delete(c.uid); }
    else { localStorage.removeItem(consentKey(c.uid)); consentMissing.add(c.uid); }
    renderCloud();
    return hasConsent(c.uid) ? 'yes' : 'no';
  } catch (e) { return known(); }
}

async function writeConsent(c) {
  const healthConsent = { v: CONSENT_VERSION, at: new Date().toISOString() };
  await withTimeout(setDoc(accountProfileRef(c), { healthConsent }, { merge: true }), SAVE_TIMEOUT_MS());
  localStorage.setItem(consentKey(c.uid), JSON.stringify(healthConsent));
  localStorage.removeItem(revokeKey(c.uid));
  consentMissing.delete(c.uid);
}

/* Перше відкриття підключеного профілю без згоди: панель відкривається сама (далі — кнопкою хмари чи спробою зберегти). */
async function checkConsent() {
  const c = activeCloud(), gen = profileGen;
  if (!c || firstRun) return;
  const state = await consentState(c);
  if (state !== 'no' || gen !== profileGen || busyApp || pending || askResolve || consentPrompted.has(c.uid)) return;
  consentPrompted.add(c.uid);
  openCloudSheet(); renderCloud();
}

/* Причина невдалої дії з хмарою — словами. */
const cloudReason = e => (cloudSilent(e) ? dict[currentLang].errCloudSilent : logoutReason(e));

let consenting = false;
async function giveConsent() {
  const c = activeCloud();
  if (!c || busyApp || consenting) return;
  const refuse = reason => showToast(dict[currentLang].consentSaveErr.replace('{reason}', () => reason), 6000);
  if (navigator.onLine === false) return refuse(dict[currentLang].errNetwork);
  if (!liveUser(c)) return refuse(dict[currentLang].logoutConnecting);
  consenting = true; renderCloud();
  try { await writeConsent(c); }
  catch (e) { return refuse(cloudReason(e)); }
  finally { consenting = false; renderCloud(); }
  if (activeCloud()?.uid !== c.uid) return;
  closeCloudSheet();
  showToast(dict[currentLang].consentSaved);
}

/* Незбережений місяць із полів і його запис лише в копію на телефоні (коли в акаунт писати не можна). */
const unsavedMonth = () => ({ id: document.getElementById('monthSelect').value, data: collectMonthData({ updatedAt: new Date().toISOString() }) });
function keepOnPhone(profileId, month) {
  if (!month || !month.id) return;
  const store = profileStorage(localStorage, profileId), key = guestMonthKey(month.id);
  store.setItem(key, JSON.stringify({ ...parseSettings(store.getItem(key)), ...month.data }));
}

/* Повзунок згоди у формі входу: доки вимкнений, «Увійти», «Створити акаунт» і «Увійти зі збереженим паролем» неактивні. */
const consentChecked = () => switchOn('healthConsent');
function renderConsentSwitch() {
  for (const id of ['btn-login', 'btn-register', 'btn-saved-login']) document.getElementById(id).disabled = !consentChecked();
}
document.getElementById('healthConsent').addEventListener('click', () => { setSwitch('healthConsent', !consentChecked()); renderConsentSwitch(); });
document.getElementById('btn-consent-agree').addEventListener('click', giveConsent);
document.getElementById('btn-consent-disconnect').addEventListener('click', () => disconnectProfile());
document.getElementById('btn-consent-delete').addEventListener('click', () => openDeleteStep());

/* ВІДКЛИКАННЯ ЗГОДИ — з панелі «Хмару підключено» чи «Потрібна згода», у два кроки. Порядок: мережа → повна копія на
   телефон (та сама, що для виходу) → deleteField() полів про здоров'я в кожному місяці → видалення healthConsent →
   вихід з акаунта. Будь-яка помилка до виходу зупиняє: профіль лишається підключеним, копія на телефоні повна. Незбережений
   місяць у хмару не пишеться — лише в копію. Акаунт і решта даних у хмарі лишаються. */
const HEALTH_FIELDS = ['l4Days', 'l4MissedShifts', 'bloodDonationDays', 'bloodBonus'];
let revokeStep = null;                   // uid, для якого в панелі відкрито підтвердження відкликання
let revoking = false;                    // триває відкликання: панель не закривається, кнопки неактивні

function showRevokeError(text = '') {
  const el = document.getElementById('revokeError');
  el.classList.toggle('hidden', !text);
  el.innerText = text;
}
function openRevokeStep() {
  const c = activeCloud();
  if (!c || busyApp || leaving) return;
  showRevokeError();
  revokeStep = c.uid;
  renderCloud();
  focusEl(document.getElementById('btn-revoke-cancel'));
}
function closeRevokeStep() {
  if (!revokeStep || revoking) return;
  revokeStep = null; showRevokeError(); renderCloud();
}

/* Після запису читаємо місяці ще раз (інший пристрій міг щось дописати); згоду прибираємо, коли полів не лишилось. */
async function removeHealthData(c, onWrite) {
  const removal = names => Object.fromEntries(names.map(name => [name, deleteField()]));
  for (let pass = 0; pass < 3; pass++) {
    const months = await withTimeout(readCloudMonths(c, getDocsFromServer), SAVE_TIMEOUT_MS());
    const found = months.filter(m => HEALTH_FIELDS.some(f => f in m.data));
    if (!found.length) {
      const snap = await withTimeout(getDocFromServer(accountProfileRef(c)), SAVE_TIMEOUT_MS());
      if (snap.exists() && 'healthConsent' in snap.data()) {
        onWrite();
        await withTimeout(setDoc(accountProfileRef(c), removal(['healthConsent']), { merge: true }), SAVE_TIMEOUT_MS());
      }
      return;
    }
    for (const { id, data } of found) {
      onWrite();
      await withTimeout(setDoc(doc(dbOf(c), "users", c.uid, "months", id), removal(HEALTH_FIELDS.filter(f => f in data)), { merge: true }), SAVE_TIMEOUT_MS());
    }
  }
  throw new Error('data-remains');
}

async function revokeConsent() {
  const profile = activeProfile(profiles), c = profile.cloud;
  if (!c || revokeStep !== c.uid || revoking || busyApp || leaving) return;
  showRevokeError();
  if (navigator.onLine === false) return renderCloud();          // кнопка неактивна, пояснення під нею
  let started = false, done = false;
  const fail = reason => {
    const t = dict[currentLang];
    const text = (started ? t.revokePartial : t.revokeFailed).replace('{reason}', () => reason);
    showRevokeError(text); showToast(text, 8000);
  };
  revoking = true; renderCloud();
  try {
    if (!(await initCloud())) return fail(dict[currentLang].errNetwork);
    subscribe(c.appName);
    if (!liveUser(c)) return fail(dict[currentLang].logoutConnecting);
    busyApp = c.appName;
    const phoneMonth = monthDirty() ? unsavedMonth() : null;
    await copyAccountToProfile(profile.id, c);
    keepOnPhone(profile.id, phoneMonth);
    await removeHealthData(c, () => { started = true; localStorage.setItem(revokeKey(c.uid), '1'); });
    await signOut(cloudApi.instance(c.appName).auth);
    const r = setProfileCloud(localStorage, profile.id, null);
    if (r.ok) profiles = r.state;
    done = true;
  } catch (e) {
    if (cloudSilent(e)) markSync(false, c.uid);
    return fail(e && e.message === 'data-remains' ? dict[currentLang].errDataRemains : cloudReason(e));
  } finally { revoking = false; busyApp = null; renderCloud(); }
  if (!done) return;
  forgetAccountCopies(c.uid);
  revokeStep = null;
  closeCloudSheet();
  showToast(dict[currentLang].toastRevoked, 6000);
  await showActiveProfile();
}

document.getElementById('btn-revoke').addEventListener('click', openRevokeStep);
document.getElementById('btn-consent-revoke').addEventListener('click', openRevokeStep);
document.getElementById('btn-revoke-cancel').addEventListener('click', closeRevokeStep);
document.getElementById('btn-revoke-yes').addEventListener('click', revokeConsent);

/* ВИДАЛЕННЯ АКАУНТА Й ДАНИХ У ХМАРІ (вимога Google Play) — з панелі «Хмару підключено», у два кроки. Порядок: мережа →
   повторний вхід паролем (його вимагає Firebase) → якщо дані телефона лишаються, повна копія з сервера (та сама, що для
   виходу) → видалення всіх users/{uid}/months/* і users/{uid}/profile/* → deleteUser → профіль стає локальним або
   видаляється. Помилка зупиняє процес; до початку видалення в хмарі нічого не змінено. Пароль не зберігається. */
let deleteStep = null;                   // uid, для якого в панелі відкрито крок підтвердження
let deleting = false;                    // триває видалення: панель не закривається, кнопки неактивні
const WRONG_PASSWORD = new Set(['auth/invalid-credential', 'auth/wrong-password', 'auth/invalid-login-credentials', 'auth/missing-password']);

/* Помилки кроку: під полем пароля або над кнопками (без аргументів — прибрати обидві). */
function showDeleteError(id = null, text = '') {
  for (const key of ['deletePasswordError', 'deleteError']) {
    const el = document.getElementById(key);
    el.classList.toggle('hidden', key !== id);
    el.innerText = key === id ? text : '';
  }
}
function resetDeleteForm() {
  const password = document.getElementById('deletePassword');
  password.value = '';
  setSwitch('deleteLocalData', false);
  showDeleteError();
}
function openDeleteStep() {
  const c = activeCloud();
  if (!c || busyApp || leaving) return;
  resetDeleteForm();
  deleteStep = c.uid;
  renderCloud();
  focusEl(document.getElementById('btn-delete-cancel'));
}
function closeDeleteStep() {
  if (!deleteStep || deleting) return;
  deleteStep = null; resetDeleteForm(); renderCloud();
}

/* Усі документи акаунта: спершу обидва списки з сервера (не прочитався — нічого не видалено), потім видалення; після нього
   читаємо ще раз — інший пристрій міг тим часом щось записати. onDelete — перед першим же видаленням. */
async function deleteCloudData(c, onDelete) {
  for (let pass = 0; pass < 3; pass++) {
    const found = [];
    for (const name of ['months', 'profile']) {
      const snaps = await withTimeout(getDocsFromServer(collection(dbOf(c), "users", c.uid, name)), SAVE_TIMEOUT_MS());
      snaps.forEach(snap => found.push([name, snap.id]));
    }
    if (!found.length) return;
    for (const [name, id] of found) {
      onDelete();
      await withTimeout(deleteDoc(doc(dbOf(c), "users", c.uid, name, id)), SAVE_TIMEOUT_MS());
    }
  }
  throw new Error('data-remains');
}

/* Акаунта вже немає: прибираємо його сліди на телефоні; профіль лишається локальним або видаляється з даними. */
async function finishDeletedAccount(profileId, c, removeLocal) {
  forgetAccountCopies(c.uid);
  forgetEmail(localStorage, c.email);
  document.getElementById('email').value = '';
  deleteStep = null; deleting = false; busyApp = null;
  resetDeleteForm();
  closeCloudSheet();
  showToast(dict[currentLang].toastAccountDeleted, 6000);
  if (!removeLocal) {
    const r = setProfileCloud(localStorage, profileId, null);
    if (r.ok) profiles = r.state;
    return showActiveProfile();
  }
  const r = deleteProfile(localStorage, profileId);
  if (r.ok) return applyProfiles(r.state, { force: true });
  if (r.error !== 'last' || !removeOnlyProfile(localStorage, profileId).ok) return showActiveProfile();
  carryInWarned.clear();
  setFirstRun(true);                                    // єдиний профіль видалено разом з даними — починаємо спочатку
  renderProfiles();
  return showActiveProfile();
}

async function deleteAccount() {
  const profile = activeProfile(profiles), c = profile.cloud;
  if (!c || deleteStep !== c.uid || deleting || busyApp || leaving) return;
  showDeleteError();
  if (navigator.onLine === false) return renderCloud();          // кнопка неактивна, пояснення під нею
  const password = document.getElementById('deletePassword').value;
  if (!password) return showDeleteError('deletePasswordError', dict[currentLang].errDeletePwdEmpty);
  const removeLocal = switchOn('deleteLocalData');
  let started = false;                                           // у хмарі вже могло щось видалитись
  const fail = reason => {
    const t = dict[currentLang];
    const text = (started ? t.deletePartial : t.deleteFailed).replace('{reason}', () => reason);
    showDeleteError('deleteError', text); showToast(text, 8000);
  };
  const reasonOf = e => {
    if (e && e.code === 'permission-denied') return dict[currentLang].errDeleteRules;
    if (cloudSilent(e)) { markSync(false, c.uid); return dict[currentLang].errCloudSilent; }
    if (e && e.message === 'data-remains') return dict[currentLang].errDataRemains;
    return logoutReason(e);
  };
  deleting = true; renderCloud();
  let removed = false;                                           // акаунт у Firebase видалено
  try {
    if (!(await initCloud())) return fail(dict[currentLang].errNetwork);
    subscribe(c.appName);
    const user = liveUser(c);
    if (!user) return fail(dict[currentLang].logoutConnecting);
    busyApp = c.appName;
    try {
      await withTimeout(reauthenticateWithCredential(user, EmailAuthProvider.credential(c.email, password)), SAVE_TIMEOUT_MS());
    } catch (e) {
      if (e && WRONG_PASSWORD.has(e.code)) return showDeleteError('deletePasswordError', dict[currentLang].errDeletePwd);
      return fail(reasonOf(e));
    }
    if (!removeLocal) {
      // незбережений місяць спершу записується в акаунт — тоді він потрапить і в копію на телефоні
      // без згоди в акаунт писати не можна — тоді він іде одразу в копію
      let phoneMonth = null;
      if (monthDirty()) {
        if ((await consentState(c)) === 'no') phoneMonth = unsavedMonth();
        else if (!(await saveBeforeLeaving({ blockedKey: 'toastDeleteAccountBlocked' }))) return;
      }
      await copyAccountToProfile(profile.id, c);
      keepOnPhone(profile.id, phoneMonth);
    }
    await deleteCloudData(c, () => { started = true; });
    await deleteUser(user);          // без власного таймауту: чекаємо справжню відповідь Firebase (у SDK є свій)
    removed = true;
  } catch (e) {
    return fail(reasonOf(e));
  } finally {
    if (!removed) { deleting = false; busyApp = null; renderCloud(); }
  }
  await finishDeletedAccount(profile.id, c, removeLocal);
}

/* «Підставити збережений пароль» (лише Android): лише заповнює поле; видалення — окремою кнопкою. */
async function fillSavedPassword() {
  const c = activeCloud();
  if (!c || deleteStep !== c.uid || deleting || pickingLogin) return;
  pickingLogin = true;
  try {
    const saved = await getSavedLogin();
    if (deleteStep !== c.uid || !sheetOpen || deleting || saved.cancelled) return;
    if (saved.none) return showToast(dict[currentLang].toastNoSavedPwd);
    if (saved.error) return showToast(dict[currentLang].toastSavedPwdErr);
    if (normalizeEmail(saved.id) !== normalizeEmail(c.email)) return showToast(dict[currentLang].errOtherAccountPwd);
    document.getElementById('deletePassword').value = saved.password;
    showDeleteError();
  } finally { pickingLogin = false; }
}

document.getElementById('btn-delete-account').addEventListener('click', openDeleteStep);
document.getElementById('btn-delete-cancel').addEventListener('click', closeDeleteStep);
document.getElementById('btn-delete-saved').addEventListener('click', fillSavedPassword);
document.getElementById('deleteLocalData').addEventListener('click', () => { if (!deleting) setSwitch('deleteLocalData', !switchOn('deleteLocalData')); });
document.getElementById('btn-delete-forever').addEventListener('click', deleteAccount);
document.getElementById('deletePassword').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); return deleteAccount(); } });

async function loadCloudData() {
  const c = activeCloud();
  if (!c) return;
  const monthVal = document.getElementById('monthSelect').value;
  if (!monthVal) return;
  const uid = c.uid, gen = profileGen;
  const currentReq = ++requestCounter;
  const stale = () => currentReq !== requestCounter || gen !== profileGen;
  const defaultSched = stateDaysFor(monthVal);
  const live = !!liveUser(c);
  let snap = null;
  try {
    if (navigator.onLine === false) throw new Error('offline');   // без мережі не чекаємо таймауту Firestore
    if (!live) throw new Error('no-session');
    snap = await getDoc(doc(dbOf(c), "users", uid, "months", monthVal));
  } catch (e) {
    if (stale()) return false;
    // Сесія ще відновлюється (старт, перемикання) — копія без повідомлень; коли Firebase відповість, профіль перезавантажиться
    const waiting = e.message === 'no-session' && !sessionExpired(c);
    if (!waiting) markSync(false, uid);
    return showCachedMonth(uid, monthVal, defaultSched, { quiet: waiting || e.message === 'no-session' });
  }
  if (stale()) return;
  markSync(true, uid);
  try {
    if (snap.exists()) {
      saveMonthCache(localStorage, uid, monthVal, snap.data());
      fillFrom(snap.data());
      if (!snap.data().scheduleDays) document.getElementById('scheduleDays').value = defaultSched;
    } else {
      clearInputs(); applyProfileToMain();
      const prev = await savedCloudMonth(uid, shiftMonthId(monthVal, 1));
      if (stale()) return;
      autoNightCarryIn(prev);
    }
    loadedUid = uid;
    updateVisibility(); await autoFillUrlopBonus(monthVal);
    if (stale()) return;
    await updateL4Cache(monthVal);
    if (stale()) return;
    await updateYtdCache(monthVal);
    if (stale()) return;
    calculateSalary();
    return true;
  } catch(e) { showToast(dict[currentLang].toastLoadErr); return false; }
}

/* Мережі немає (або Firestore не відповів): показуємо останню локальну копію місяця, а без копії — порожній місяць (щоб не
   лишились поля іншого місяця чи профілю). Повертає 'cache', якщо копія є, інакше false (з тостом, якщо не quiet). */
async function showCachedMonth(uid, monthVal, defaultSched, { quiet = false } = {}) {
  const cached = loadMonthCache(localStorage, uid, monthVal);
  loadedUid = uid;
  if (!cached) {
    clearInputs(); applyProfileToMain(); updateVisibility();
    await updateYtdCache(monthVal); calculateSalary();
    if (!quiet) showToast(dict[currentLang].toastLoadErr);
    return false;
  }
  fillFrom(cached.data);
  if (!cached.data.scheduleDays) document.getElementById('scheduleDays').value = defaultSched;
  updateVisibility(); await updateYtdCache(monthVal); calculateSalary();
  const when = new Date(cached.savedAt).toLocaleDateString(currentLang === 'pl' ? 'pl-PL' : 'uk-UA');
  if (!quiet || navigator.onLine === false) showToast(dict[currentLang].toastLoadCached + when);
  return 'cache';
}

document.getElementById('btn-sync-down').addEventListener('click', async () => { if (await loadCloudData() === true) showToast(dict[currentLang].toastLoadCloud); });

function saveLocalGuestData() {
  if (activeCloud()) return;                            // дані підключеного профілю зберігає «Зберегти місяць» у хмару
  const monthVal = document.getElementById('monthSelect').value;
  if (!monthVal) return;
  const store = guestStore(), key = guestMonthKey(monthVal);
  let prev = null;
  try { prev = JSON.parse(store.getItem(key)); } catch (e) { /* пошкоджений запис — замінюється */ }
  store.setItem(key, JSON.stringify({ ...keptLegacyBonusFields(prev), ...collectMonthData() }));
}

function loadLocalGuestData() {
  const monthVal = document.getElementById('monthSelect').value;
  if (!monthVal) return;
  const saved = guestStore().getItem(guestMonthKey(monthVal));
  if (saved) {
    try { fillFrom(JSON.parse(saved)); } catch(e) { clearInputs(); applyProfileToMain(); }
  } else {
    clearInputs(); applyProfileToMain();
    autoNightCarryIn(localRecords()[shiftMonthId(monthVal, 1)]);
  }
  updateVisibility();
}

/* Місяць локального профілю разом із тим, що для акаунта робить loadCloudData: «Сер. за 1 дн.», ставка L4, поріг PIT. */
async function loadLocalData() {
  const monthVal = document.getElementById('monthSelect').value;
  if (!monthVal || activeCloud()) return;
  const currentReq = ++requestCounter;
  loadLocalGuestData();
  await autoFillUrlopBonus(monthVal);
  if (currentReq !== requestCounter) return;
  await updateL4Cache(monthVal);
  if (currentReq !== requestCounter) return;
  await updateYtdCache(monthVal);
  if (currentReq !== requestCounter) return;
  calculateSalary();
}

function clearInputs() {
  discardMonthEdits();                                   // поля замінюються даними іншого завантаження
  closeUrlopHint();
  document.querySelectorAll('input[type=number]').forEach(el => {
    if(el.id !== 'scheduleDays' && el.id !== 'profBaseSalary' && el.id !== 'baseSalary') el.value = '';
  });
  document.getElementById('extraBonus').value = '';
  setBonusForm(15);
  setSwitch('nightCarryOut', false);
  setCarryIn(false);
  const monthVal = document.getElementById('monthSelect').value;
  if(monthVal) document.getElementById('scheduleDays').value = stateDaysFor(monthVal);
}

function initMonths() {
  const select = document.getElementById('monthSelect');
  const currentVal = select.value; select.innerHTML = '';
  const dNames = dict[currentLang].monthNames;
  const months = monthList();
  for (const { id, year, monthIdx } of months) {
    let opt = document.createElement('option'); opt.value = id; opt.text = dNames[monthIdx] + " " + year;
    select.appendChild(opt);
  }
  select.value = currentVal || months.find(m => m.offset === 0).id;
}

/* ВІДПУСКНІ: підготовка даних з хмари (сам алгоритм — у calc.js) */

async function getAutoDailyUrlopBonus(currentMonthVal) {
  const year = parseInt(currentMonthVal.split('-')[0]);
  const cur = {
    baseSalary: Math.max(0, parseFloat(document.getElementById('baseSalary').value) || Number(userProfile.baseSalary)),
    minWage: getMinWage(year)
  };
  try {
    return computeDailyUrlopBonus(await sourceRecords(), currentMonthVal, cur);
  } catch (e) { return 0; }
}

async function autoFillUrlopBonus(monthVal) {
  const gen = profileGen;
  const vacDays = Math.max(0, parseInt(document.getElementById('vacationDays').value) || 0);
  const urlopInput = document.getElementById('urlopBonus');
  if (fullFeatures && vacDays > 0 && (!urlopInput.value || parseFloat(urlopInput.value) === 0)) {
    const autoDaily = await getAutoDailyUrlopBonus(monthVal);
    if (autoDaily > 0 && gen === profileGen) urlopInput.value = autoDaily.toFixed(2);
  }
}

/* Накопичена з початку року база PIT (для порога 120 000): місяці року ПЕРЕД поточним.
   Акаунт — з хмари, а без мережі з локальної копії; локальний профіль — його збережені місяці. */
let ytdState = { monthVal: '', prev: 0, found: 0, expected: 0 };
async function updateYtdCache(monthVal) {
  const [y, m] = monthVal.split('-');
  const yearIds = Array.from({ length: parseInt(m) - 1 }, (_, j) => `${y}-${String(j + 1).padStart(2, '0')}`);
  const gen = profileGen, records = await sourceRecords({ cached: yearIds });
  if (gen === profileGen) ytdState = yearToDate(records, monthVal, userProfile);
}

async function updateL4Cache(currentMonthVal) {
  const [yStr, mStr] = currentMonthVal.split('-'); let cYear = parseInt(yStr); let cMonth = parseInt(mStr);
  let targetMonths = [];
  for (let i = 1; i <= 12; i++) {
    let pMonth = cMonth - i; let pYear = cYear;
    if (pMonth <= 0) { pMonth += 12; pYear -= 1; }
    targetMonths.push(pYear + "-" + String(pMonth).padStart(2, '0'));
  }
  try {
    const gen = profileGen;
    const records = await sourceRecords();
    if (gen !== profileGen) return;
    let totalNetBase = 0; let monthsFound = 0;
    Object.keys(records).forEach(id => {
      if (targetMonths.includes(id)) {
        const docObj = { id, data: records[id] };
        const data = docObj.data;
        const pBase = Math.max(0, parseFloat(data.baseSalary) || userProfile.baseSalary);
        let pPct, pPPct;
        if (hasBonusTotal(data)) {
          ({ quality: pPct, presence: pPPct } = bonusSplit(data.bonusTotalPct, parseInt(data.l4Days) || 0));
        } else {
          pPct = parseFloat(data.bonusPctSelect); if (isNaN(pPct)) pPct = 10;
          pPPct = parseFloat(data.presencePctSelect); if (isNaN(pPPct)) pPPct = parseInt(data.l4Days) > 0 ? 0 : 5;
        }
        const mS = Math.max(0, parseInt(data.morningShifts) || 0);
        const aS = Math.max(0, parseInt(data.afternoonShifts) || 0);
        const nS = Math.max(0, parseInt(data.nightShifts) || 0);
        const overM = Math.max(0, parseInt(data.overtimeMorningShifts) || 0);
        const overN = Math.max(0, parseInt(data.overtimeNightShifts) || 0);
        const over = Math.max(0, parseFloat(data.overtimeDays) || 0);
        const wknd = Math.max(0, parseInt(data.weekendDays) || 0);
        const pYear = parseInt(docObj.id.split('-')[0]); const pMonthIdx = parseInt(docObj.id.split('-')[1]) - 1;
        const stDays = getNormHours(pYear, pMonthIdx) / 8;
        const pSched = parseInt(data.scheduleDays) || stDays;
        const res = compute({
          baseSalary: pBase, stateDays: stDays, schedDays: pSched, regWorkedDays: mS + aS + nS,
          morningShifts: mS, nightShifts: nS, overtimeMorningShifts: overM, overtimeNightShifts: overN,
          weekendDays: wknd, overtimeDays: over, vacDays: 0, dailyUrlopBonus: 0, extraBonus: 0,
          bloodDonationDays: 0, l4Days: 0, isPremium: false,
          isUnder26: userProfile.under26 === 'yes', ppkActive: userProfile.ppk === 'yes', insuranceActive: userProfile.insurance === 'yes', extraDeductionAmount: deductionOf(userProfile),
          qualityBonusPct: pPct, presenceBonusPct: pPPct, year: pYear, nightHoursAdjust: nightHoursAdjustOf(data)
        });
        totalNetBase += (res.gross * (1 - CONFIG.ZUS)); monthsFound++;
      }
    });
    window.cachedL4DailyRate = monthsFound > 0 ? (totalNetBase / monthsFound) / 30 : null;
  } catch(e) { console.warn('updateL4Cache:', e); }
}

function calculateSalary() {
  updateVisibility();
  const monthVal = document.getElementById('monthSelect').value;
  if (!monthVal) return updateUI(0, 0);
  const [yStr, mStr] = monthVal.split('-');
  const cYear = parseInt(yStr); const cMonthIdx = parseInt(mStr) - 1;
  const stateDays = getNormHours(cYear, cMonthIdx) / 8;
  let baseSalary = Math.max(0, parseFloat(document.getElementById('baseSalary').value) || userProfile.baseSalary);
  const schedInput = document.getElementById('scheduleDays');
  const bonusL4Days = Math.max(0, parseInt(document.getElementById('l4Days').value) || 0);   // як у записі місяця, без огляду на fullFeatures
  const split = bonusSplit(selectedBonusPct(), bonusL4Days);
  const inputs = {
    baseSalary, stateDays, year: cYear,
    schedDays: parseInt(schedInput.value) || stateDays,
    morningShifts: Math.max(0, parseInt(document.getElementById('morningShifts').value) || 0),
    afternoonShifts: Math.max(0, parseInt(document.getElementById('afternoonShifts').value) || 0),
    nightShifts: Math.max(0, parseInt(document.getElementById('nightShifts').value) || 0),
    overtimeDays: Math.max(0, parseFloat(document.getElementById('overtimeDays').value) || 0),
    overtimeMorningShifts: Math.max(0, parseInt(document.getElementById('overtimeMorningShifts').value) || 0),
    overtimeNightShifts: Math.max(0, parseInt(document.getElementById('overtimeNightShifts').value) || 0),
    weekendDays: Math.max(0, parseInt(document.getElementById('weekendDays').value) || 0),
    vacDays: fullFeatures ? Math.max(0, parseInt(document.getElementById('vacationDays').value) || 0) : 0,
    dailyUrlopBonus: fullFeatures ? Math.max(0, parseFloat(document.getElementById('urlopBonus').value) || 0) : 0,
    extraBonus: Math.max(0, parseFloat(document.getElementById('extraBonus').value) || 0),
    bloodDonationDays: fullFeatures ? Math.max(0, parseInt(document.getElementById('bloodDonationDays').value) || 0) : 0,
    l4Days: fullFeatures ? Math.max(0, parseInt(document.getElementById('l4Days').value) || 0) : 0,
    qualityBonusPct: legacyBonus ? legacyBonus.quality : split.quality,
    presenceBonusPct: legacyBonus ? legacyBonus.presence : split.presence,
    isUnder26: userProfile.under26 === 'yes',
    ppkActive: userProfile.ppk === 'yes',
    insuranceActive: userProfile.insurance === 'yes',
    extraDeductionAmount: deductionOf(userProfile),
    isPremium: fullFeatures, l4DailyRateCached: window.cachedL4DailyRate,
    nightHoursAdjust: nightHoursAdjustOf({ nightCarryOut: isCarryOn('nightCarryOut'), nightCarryIn: isCarryOn('nightCarryIn') })
  };
  inputs.regWorkedDays = inputs.morningShifts + inputs.afternoonShifts + inputs.nightShifts;
  const res = compute(inputs);
  // Поріг PIT 120 000: зі збережених місяців року (акаунт або локальний профіль). Нижче порога extraPit = 0,
  // тож результат такий самий, як у compute(); понад поріг — 32% замість 12% з надлишку.
  const ytd = fullFeatures && ytdState.monthVal === monthVal && !inputs.isUnder26 ? ytdState : null;
  const extraPit = ytd ? pitExtra(res, ytd.prev) : 0;
  const net = res.net - extraPit;
  if (inputs.bloodDonationDays > 0) document.getElementById('bloodBonus').value = res.autoDailyBlood.toFixed(2);
  updateUI(res.gross, net);
  const adj = inputs.nightHoursAdjust;
  document.getElementById('infoNightCarryVal').innerText = adj > 0 ? `+${adj}` : adj < 0 ? `−${-adj}` : '0';
  const totalNightMinutes = Math.round(((res.totalMorningShifts * (10/60)) + Math.max(0, res.totalNightShifts * 8 + adj)) * 60);
  const nHours = Math.floor(totalNightMinutes / 60); const nMins = totalNightMinutes % 60;
  document.getElementById('infoNightHours').innerText = nHours > 0 ? `${nHours} ${dict[currentLang].hoursShort} ${nMins} ${dict[currentLang].minsShort}` : `${nMins} ${dict[currentLang].minsShort}`;
  showBonusRow(res.presenceBonusPct + res.qualityBonusPct, selectedBonusPct(), bonusL4Days);
  document.getElementById('infoNightShiftsCount').innerText = res.totalNightShifts;
  setFormatSum('infoBasePayVal', res.adjustedBase);
  setFormatSum('infoBonusSum', res.bonusAmount, true);
  setFormatSum('infoExtraBonusSum', res.extraBonus, true);
  setFormatSum('infoNightTimeSum', res.totalNightTimePay);
  setFormatSum('infoNightShiftSum', res.totalNightShiftPay);
  setFormatSum('infoWeekendSum', res.totalWeekendPay);
  setFormatSum('infoOvertimeSum', res.totalOvertimePay);
  setFormatSum('infoOvertimeNetSum', res.totalOvertimeNet, true);
  setFormatSum('infoVacationSum', res.totalUrlopBonus);
  setFormatSum('infoBloodSum', res.bloodDonationPay);
  setFormatSum('infoL4Sum', res.l4Pay);
  document.getElementById('infoTotalBrutto').innerText = formatPLN(res.gross);
  document.getElementById('infoTotalNetto').innerText = formatPLN(net);
  document.getElementById('rowPitExtra').classList.toggle('hidden', !(extraPit > 0));
  document.getElementById('infoPitExtraVal').innerText = formatPLN(extraPit);
  document.getElementById('rowPitYtd').classList.toggle('hidden', !ytd);
  document.getElementById('pitYtdNote').classList.toggle('hidden', !(ytd && ytd.found < ytd.expected));
  if (ytd) {
    document.getElementById('infoPitYtdVal').innerText = formatPLN(ytd.prev + pitBaseOf(res));
    document.getElementById('pitYtdNote').innerText = dict[currentLang].pitYtdNote.replace('{found}', ytd.found).replace('{expected}', ytd.expected);
  }
  document.getElementById('infoWorkedDaysVal').innerText = res.regWorkedDays;
  document.getElementById('infoTotalDaysVal').innerText = res.totalEngagedDays;
  document.getElementById('infoSchedVal').innerText = inputs.schedDays;
  document.getElementById('infoNightTariffVal').innerText = formatPLN(res.nightTariff) + dict[currentLang].perHour;
  const wage = minWageInfo(cYear);
  const wageText = wage.source === 'official' ? ''
    : (wage.source === 'user' ? dict[currentLang].minWageUser : dict[currentLang].minWageUnknown)
      .replace('{year}', cYear).replace('{sum}', formatPLN(wage.value)).replace('{knownYear}', wage.knownYear);
  document.getElementById('minWageNote').classList.toggle('hidden', !wageText);
  document.getElementById('minWageNote').innerText = wageText;
  showBreakdown(res, inputs, extraPit);
}

/* Згорнутий список відрахувань унизу «Деталей». ZUS, NFZ і PIT показуються завжди, решта — лише ненульові. */
function showBreakdown(res, inputs, extraPit) {
  const b = deductionsBreakdown(res, inputs, extraPit);
  const put = (id, text) => { document.getElementById(id).innerText = text; };
  const row = (name, value, always = false) => {
    document.getElementById('ded' + name).classList.toggle('hidden', !always && value === 0);
    put(`ded${name}Val`, formatPLN(value));
  };
  put('deductionsTitle', dict[currentLang].dedTitle.replace('{sum}', formatPLN(b.total)));
  row('ZusEmerytalne', b.rows.zusEmerytalne, true);
  row('ZusRentowe', b.rows.zusRentowe, true);
  row('ZusChorobowe', b.rows.zusChorobowe, true);
  row('Nfz', b.rows.nfz, true);
  row('Pit', b.rows.pit, true);
  put('dedPitLabel', inputs.isUnder26 ? dict[currentLang].dedPitExempt : dict[currentLang].dedPit);
  if (inputs.isUnder26) put('dedPitVal', '');          // «— 0» уже в назві рядка
  row('PitExtra', b.rows.pitExtra);
  row('Ppk', b.rows.ppk);
  row('BenefitZus', b.rows.benefitZus);
  row('BenefitTax', b.rows.benefitTax);
  row('Extra', b.rows.deduction);
  row('Laundry', b.laundry);
  put('dedLaundryVal', '+' + formatPLN(b.laundry));
  put('dedTotalVal', formatPLN(b.total));
  put('dedCheckVal', `${formatPLN(res.gross)} − ${formatPLN(b.total)} + ${formatPLN(b.laundry)} = ${formatPLN(res.net - extraPit)}`);
  document.getElementById('dedRoundNote').classList.toggle('hidden', !(b.roundingDiffers || b.checkDiffers));
}

/* «Деталі»: «Премія 15 %», а коли L4 зменшив обраний відсоток — ще «(15 % − 2,5 % за L4)». */
function showBonusRow(pct, selected, l4Days) {
  const fmt = v => String(v).replace('.', ',') + dict[currentLang].pctSign;
  const reduced = pct !== selected && pct === effectiveBonusPct(selected, l4Days);
  document.getElementById('infoBonusPct').innerText = fmt(pct);
  document.getElementById('infoBonusL4').innerText = reduced
    ? dict[currentLang].infoBonusL4.replace('{selected}', fmt(selected)).replace('{cut}', fmt(l4BonusCut(l4Days))) : '';
}

function setFormatSum(id, val, isHighlight = false) {
  const el = document.getElementById(id);
  if (el) { el.innerText = formatPLN(val); el.style.color = val === 0 ? 'var(--text-muted)' : (isHighlight ? 'var(--success)' : 'var(--text-main)'); }
}

function updateUI(g, n) {
  refreshPeriod();
  document.getElementById('grossResult').innerText = formatPLN(g);
  document.getElementById('netResult').innerText = formatPLN(n);
}

const appBody = document.getElementById('app-body');

/* Поля, що очищаються від дотику: числові та позначені data-clear-on-focus. Значення атрибута — що показати,
   коли користувач стер таке поле й вийшов (відрахування: «0»; мінімалка: порожньо = видалити). */
const clearsOnFocus = el => el.tagName === 'INPUT' && !el.readOnly && (el.type === 'number' || el.hasAttribute('data-clear-on-focus'));

appBody.addEventListener('focusin', e => {
  if (clearsOnFocus(e.target)) {
    e.target.dataset.prevVal = e.target.value; e.target.value = '';
    delete e.target.dataset.edited;
  }
});

/* Позначаємо, що користувач щось вводив у полі: тоді порожнє значення — його свідомий вибір,
   і старе значення при виході з поля повертати не можна (розрахунок і збереження вже з порожнім). */
appBody.addEventListener('input', e => {
  if (e.target.dataset && e.target.dataset.prevVal !== undefined) e.target.dataset.edited = '1';
});

appBody.addEventListener('focusout', e => {
  if (clearsOnFocus(e.target)) {
    if (e.target.value === '' && e.target.dataset.prevVal !== undefined) {
      if (!e.target.dataset.edited) {
        e.target.value = e.target.dataset.prevVal;               // просто торкнулись і вийшли — повертаємо як було
      } else if (e.target.id === 'baseSalary') {
        e.target.value = userProfile.baseSalary;                 // порожня ставка = ставка з профілю (так рахує calculateSalary)
        saveLocalGuestData();
      } else if (e.target.type !== 'number' && e.target.getAttribute('data-clear-on-focus')) {
        e.target.value = e.target.getAttribute('data-clear-on-focus');
      }
    }
    if (e.target.id === 'scheduleDays' && !e.target.value) {
      e.target.value = stateDaysFor(document.getElementById('monthSelect').value);
      calculateSalary();
    }
    delete e.target.dataset.prevVal; delete e.target.dataset.edited;
    if (e.target.id === 'profExtraDeduction') settleDeduction();   // після повернення попереднього значення чи «0»
  }
});

appBody.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'monthSelect' || !isMonthField(e.target)) return;
  markMonthEdited();
  leaveLegacyBonus(id);
  if (SCHED_IDS.includes(id)) syncSchedule();
  calculateSalary(); saveLocalGuestData();
  if (id === 'vacationDays') {
    revealUrlopHintOnce();
    autoFillUrlopBonus(document.getElementById('monthSelect').value).then(() => { calculateSalary(); saveLocalGuestData(); });
  }
});

appBody.addEventListener('change', e => {
  const id = e.target.id;
  if (id === 'monthSelect') {
    discardMonthEdits();                                 // незбережене в попередньому місяці відкинуто
    document.getElementById('scheduleDays').value = stateDaysFor(e.target.value);
    if (activeCloud()) loadCloudData(); else return loadLocalData();
  } else if (isMonthField(e.target)) {
    markMonthEdited();
    leaveLegacyBonus(id);
    calculateSalary(); saveLocalGuestData();
  }
});

/* Дотик до повзунка чи до його рядка (<label>): зміна місяця, як і в інших полів. */
function toggleCarry(id) {
  if (document.getElementById(id).disabled) return;
  setSwitch(id, !switchOn(id));
  if (id === 'nightCarryIn') document.getElementById('nightCarryInHint').classList.add('hidden');   // далі це вибір користувача
  markMonthEdited();
  leaveLegacyBonus(id);
  calculateSalary(); saveLocalGuestData();
  if (id === 'nightCarryOut' && !activeCloud()) warnGuestNextCarryIn();
}
for (const id of CARRY_IDS) document.getElementById(id).addEventListener('click', () => toggleCarry(id));

/* Гість зберігається одразу при редагуванні, тож підказуємо в момент, коли вмикають перехід. */
function warnGuestNextCarryIn() {
  const monthVal = document.getElementById('monthSelect').value;
  const next = localRecords()[shiftMonthId(monthVal, -1)];
  if (takeNextCarryInWarning(monthVal, { nightCarryOut: isCarryOn('nightCarryOut') }, next)) showToast(dict[currentLang].toastNextCarryIn, 8000);
}

document.addEventListener('click', e => {
  const p = e.target.closest('[data-page]'); if (p) { switchPage(Number(p.dataset.page)); return; }
  const st = e.target.closest('[data-step]');
  if (st) { const s = document.getElementById('monthSelect'), i = s.selectedIndex + Number(st.dataset.step);
    if (i >= 0 && i < s.options.length) { s.selectedIndex = i; s.dispatchEvent(new Event('change', { bubbles: true })); } }
});

// «Параметри» → «Вигляд» (обробники тут, а не в розмітці: CSP без 'unsafe-inline')
document.getElementById('langUk').addEventListener('click', () => window.setLang('uk'));
document.getElementById('langPl').addEventListener('click', () => window.setLang('pl'));
document.getElementById('themeSwitch').addEventListener('click', () => window.setTheme(switchOn('themeSwitch') ? 'light' : 'dark'));

/* ВКЛАДКА «ПРОФІЛЬ»: рядок профілів-«пігулок» (дотик — одразу активний), «+», «i»; назва й налаштування; «Зберегти».
   Видалення — у два кроки на сторінці (без alert/confirm/prompt). */
let profileEdit = null;          // null | { kind: 'add' } | { kind: 'first' } (перший запуск)
let profileDeleteId = null;      // профіль, видалення якого чекає підтвердження

function renderProfiles() {
  const t = dict[currentLang];
  const kind = profileEdit ? profileEdit.kind : null;
  document.getElementById('profileList').replaceChildren(...profiles.list.map(p => profilePill(profileLabel(p), p.id === profiles.active && kind !== 'add', p.id, !!p.cloud)));
  document.getElementById('btn-profile-add').setAttribute('aria-pressed', String(kind === 'add'));
  if (profiles.list.length <= 1) profileDeleteId = null;
  const target = profiles.list.find(p => p.id === profileDeleteId);
  document.getElementById('btn-profile-delete').classList.toggle('hidden', !!kind || profiles.list.length <= 1);
  document.getElementById('btn-profile-cancel').classList.toggle('hidden', kind !== 'add');
  document.getElementById('profileDelete').classList.toggle('hidden', !target);
  document.getElementById('profileDeleteText').innerText = !target ? '' : target.cloud
    ? t.profileDeleteCloudConfirm.replace('{name}', profileLabel(target)).replace('{email}', target.cloud.email)
    : t.profileDeleteConfirm.replace('{name}', profileLabel(target));
  document.getElementById('profileFoot').classList.toggle('hidden', !!target);
  document.getElementById('btn-save-profile').textContent = kind === 'first' ? t.firstCreate : t.profileNameSave;
  document.getElementById('btn-save-profile').classList.toggle('wide', kind === 'first');
  // Поле «Назва»: назва активного профілю (інший профіль або автоназва іншою мовою — оновлюємо; введене до «Зберегти» не чіпаємо)
  const nameInput = document.getElementById('profileName'), active = activeProfile(profiles);
  if (!kind && (nameInput.dataset.profileId !== profiles.active || active.autoName)) nameInput.value = profileLabel(active);
  nameInput.dataset.profileId = kind ? '' : profiles.active;
  renderWho();
  renderBackup();
}

/* Під назвою застосунку в шапці: назва активного профілю (на першому запуску — нічого). */
function renderWho() {
  const el = document.getElementById('whoBadge');
  const text = firstRun ? '' : profileLabel(activeProfile(profiles));
  el.textContent = text;
  el.setAttribute('title', text);
}

/* «Пігулка»: коло з першою літерою + назва; у підключеного профілю — маленька хмара після назви. */
const SVG_NS = 'http://www.w3.org/2000/svg';
function profilePill(name, active, id, connected) {
  const make = (tag, className, text) => { const el = document.createElement(tag); el.className = className; if (text !== undefined) el.textContent = text; return el; };
  const letter = [...String(name).trim()][0];
  const btn = make('button', 'prof-pill'), ini = make('span', 'prof-ini', letter ? letter.toLocaleUpperCase() : '?'), label = make('span', 'prof-name', name);
  btn.type = 'button';
  ini.setAttribute('aria-hidden', 'true');
  btn.setAttribute('aria-pressed', String(active));
  btn.setAttribute('title', name);
  btn.appendChild(ini); btn.appendChild(label);
  if (connected) {
    const svg = document.createElementNS(SVG_NS, 'svg'), use = document.createElementNS(SVG_NS, 'use');
    svg.setAttribute('class', 'icon pill-cloud'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', dict[currentLang].ariaCloudProfile);
    use.setAttribute('href', '#i-cloud');
    svg.appendChild(use); btn.appendChild(svg);
  }
  btn.addEventListener('click', () => (id === profiles.active ? closeProfilePanels() : switchProfile(id)));
  return btn;
}

let profileNameError = null;
function showProfileNameError(error) {
  profileNameError = error;
  const el = document.getElementById('profileNameError');
  el.classList.toggle('hidden', !error);
  el.innerText = error === 'duplicate' ? dict[currentLang].errProfileDuplicate : error ? dict[currentLang].errProfileName : '';
}

/* «+»: та сама форма з порожньою назвою й налаштуваннями нового профілю. */
async function openAddProfile() {
  if (firstRun || leaving) return;
  if (monthDirty() && !(await saveBeforeLeaving({ canSkip: true }))) return;
  profileEdit = { kind: 'add' }; profileDeleteId = null;
  const input = document.getElementById('profileName');
  input.value = '';
  fillProfileForm(NEW_PROFILE());
  showProfileNameError(null);
  renderProfiles();
  if (input.focus) input.focus();
}

/* «Скасувати» (і дотик до активної пігулки): назад до активного профілю — його назва й налаштування. */
function closeProfilePanels() {
  if (profileEdit && profileEdit.kind === 'first') return;
  const wasAdding = !!(profileEdit && profileEdit.kind === 'add');
  profileEdit = null; profileDeleteId = null; showProfileNameError(null);
  if (wasAdding) { document.getElementById('profileName').dataset.profileId = ''; fillProfileForm(userProfile); }
  renderProfiles();
}

/* Інший активний профіль (або видалено активний): одразу перезавантажуємо місяць, налаштування профілю, «Деталі», статистику. */
async function applyProfiles(state, { force = false } = {}) {
  const changed = force || state.active !== profiles.active;
  const wasAdding = !!(profileEdit && profileEdit.kind === 'add');
  profiles = state; profileEdit = null; profileDeleteId = null;
  renderProfiles();
  if (wasAdding && !changed) fillProfileForm(userProfile);
  if (!changed) return;
  carryInWarned.clear();
  await showActiveProfile();
}

/* ЗБЕРЕЖЕННЯ ПЕРЕД ПЕРЕМИКАННЯМ (пігулка, «+», видалення) І ВИХОДОМ: незбережений місяць підключеного профілю
   записується так само, як кнопкою «Зберегти місяць». Не вдалось — false: профіль лишається, показано причину.
   Виняток — перемикання (canSkip), коли немає зв'язку: користувач вибирає «Залишитись» (false) або «Перемкнути без
   збереження» (true; незбережене зникає, коли завантажиться інший профіль). Поки триває запис чи вибір, інші
   перемикання й вихід не приймаються. */
let leaving = false;
let skippedRev = -1;             // «+» без збереження: ці самі зміни вдруге (під час створення профілю) не питаємо
async function saveBeforeLeaving({ blockedKey = 'toastSwitchBlocked', canSkip = false } = {}) {
  const from = profiles.active;
  leaving = true;
  try {
    let saved = null;
    while (monthDirty() && profiles.active === from) {          // змінили ще раз, поки писали, — записуємо знову
      saved = await saveMonth();
      if (saved.ok) continue;
      if (canSkip && saved.noLink) {
        if (!(await askSwitchUnsaved()) || profiles.active !== from) return false;
        skippedRev = editRev;
        return true;
      }
      showToast(dict[currentLang][blockedKey].replace('{reason}', saved.reason), 8000);
      return false;
    }
    if (profiles.active !== from) return false;                  // профіль тим часом змінився без нас
    if (saved) {
      showToast(dict[currentLang].toastMonthSaved);
      await warnCloudNextCarryIn(saved, dict[currentLang].toastMonthSaved);
    }
    return profiles.active === from;
  } finally { leaving = false; }
}

/* «Не збережено: немає зв'язку» — на сторінці, без діалогів браузера. Esc, «Назад» і дотик до затемнення = «Залишитись». */
let askResolve = null;
function showAsk(open) {
  for (const id of ['switchAsk', 'switchBackdrop']) document.getElementById(id).classList.toggle('hidden', !open);
  for (const id of ['appHeader', 'appMain']) document.getElementById(id).inert = open;
}
function askSwitchUnsaved() {
  closeCloudSheet();
  showAsk(true);
  focusEl(document.getElementById('btn-ask-stay'));
  return new Promise(resolve => { askResolve = resolve; });
}
function answerAsk(leave) {
  if (!askResolve) return false;
  const resolve = askResolve;
  askResolve = null;
  showAsk(false);
  resolve(leave);
  return true;
}
document.getElementById('btn-ask-stay').addEventListener('click', () => answerAsk(false));
document.getElementById('btn-ask-leave').addEventListener('click', () => answerAsk(true));
document.getElementById('switchBackdrop').addEventListener('click', () => answerAsk(false));

async function switchProfile(id) {
  if (leaving) return;
  if (monthDirty() && !(await saveBeforeLeaving({ canSkip: true }))) return;
  const r = setActiveProfile(localStorage, id);
  if (r.ok) await applyProfiles(r.state);
}

/* «+» → «Зберегти»: новий профіль з налаштуваннями з форми, одразу активний. */
async function createAnotherProfile(nameText, settings) {
  if (leaving) return;
  // місяць могли змінити, поки заповнювали форму
  if (monthDirty() && editRev !== skippedRev && !(await saveBeforeLeaving({ canSkip: true }))) return;
  const r = createProfile(localStorage, nameText);
  if (!r.ok) return showProfileNameError(r.error);
  profileStorage(localStorage, r.id).setItem(GUEST_PROFILE_KEY, JSON.stringify(settings));
  await applyProfiles(setActiveProfile(localStorage, r.id).state);
  showToast(dict[currentLang].toastProfOk);
}

/* Перший запуск → «Створити профіль»: profiles_v1 з профілем 'default' під введеною назвою + його налаштування;
   далі звичайний застосунок на вкладці «Розрахунок». */
async function createFirstProfile(nameText, settings) {
  ensureProfiles(localStorage, new Date(), recoveredName);
  const r = renameProfile(localStorage, DEFAULT_ID, nameText);
  if (!r.ok) return showProfileNameError(r.error);
  profileStorage(localStorage, DEFAULT_ID).setItem(GUEST_PROFILE_KEY, JSON.stringify(settings));
  setFirstRun(false);
  await applyProfiles(r.state, { force: true });
}

/* Екран першого запуску: вкладка «Профіль» без нижнього меню, з привітанням і кнопкою «Створити профіль». */
function setFirstRun(on) {
  const was = firstRun;
  firstRun = on;
  document.getElementById('app-body').classList.toggle('first-run', on);
  if (on) {
    profiles = MEMORY_PROFILES();
    profileEdit = { kind: 'first' }; profileDeleteId = null;
    document.getElementById('profileName').value = '';
    showProfileNameError(null);
    switchPage(4);
  } else if (was) {
    if (profileEdit && profileEdit.kind === 'first') profileEdit = null;
    switchPage(1);
  }
}

/* Видалення профілю. Підключений — спершу вихід з його акаунта (без копіювання), потім його ключі й копії; дані в хмарі
   не видаляються. Без Firebase вийти неможливо, тож і профіль не видаляється (інакше сесія лишилась би на пристрої). */
async function confirmDeleteProfile() {
  const id = profileDeleteId;
  const target = profiles.list.find(p => p.id === id);
  if (!target || profiles.list.length <= 1 || busyApp || leaving) return;
  const c = target.cloud;
  // Є куди зберегти (мережа й сеанс) — спершу зберігаємо місяць; інакше профіль видаляється, як і раніше.
  if (monthDirty() && id === profiles.active && navigator.onLine !== false && liveUser(c) && (await consentState(c)) !== 'no') {
    if (!(await saveBeforeLeaving({ blockedKey: 'toastDeleteBlocked' })) || busyApp) return;
  }
  if (c) {
    if (!(await initCloud())) return showToast(dict[currentLang].toastOffline);
    busyApp = c.appName;
    try {
      subscribe(c.appName);
      await signOut(cloudApi.instance(c.appName).auth);
      forgetAccountCopies(c.uid);
    } catch (e) { return showToast(dict[currentLang].toastLogoutErr); }
    finally { busyApp = null; }
  }
  const r = deleteProfile(localStorage, id);
  profileDeleteId = null;
  if (r.ok) await applyProfiles(r.state); else renderProfiles();
}

document.getElementById('btn-profile-add').addEventListener('click', openAddProfile);
document.getElementById('btn-profile-cancel').addEventListener('click', closeProfilePanels);
document.getElementById('btn-profile-delete').addEventListener('click', () => {
  if (profiles.list.length <= 1) return;
  profileEdit = null; profileDeleteId = profiles.active; renderProfiles();
});
document.getElementById('btn-profile-delete-yes').addEventListener('click', confirmDeleteProfile);
document.getElementById('btn-profile-delete-no').addEventListener('click', closeProfilePanels);
document.getElementById('profileName').addEventListener('input', () => showProfileNameError(null));
/* «i» біля рядка профілів: пояснення згорнуте, дотик розгортає / згортає. */
function showProfilesInfo(open) {
  document.getElementById('btn-profiles-info').setAttribute('aria-expanded', String(open));
  document.getElementById('profilesInfo').classList.toggle('hidden', !open);
}
showProfilesInfo(false);
document.getElementById('btn-profiles-info').addEventListener('click', () => showProfilesInfo(document.getElementById('btn-profiles-info').getAttribute('aria-expanded') !== 'true'));

/* ПАНЕЛЬ ХМАРИ (знизу; відкривається кнопкою хмари в шапці). role="dialog", aria-modal; фокус — у панель і назад на кнопку.
   Закривається хрестиком, дотиком до затемнення, Esc і кнопкою «Назад» (Android: MainActivity викликає salaryBack();
   у браузері — запис в історії й popstate). */
let sheetOpen = false;
const sheetEl = () => document.getElementById('cloudSheet');
const focusEl = el => { if (el && el.focus) el.focus(); };
function openCloudSheet() {
  if (sheetOpen) return;
  sheetOpen = true;
  sheetEl().classList.remove('hidden');
  document.getElementById('cloudBackdrop').classList.remove('hidden');
  document.getElementById('app-body').classList.add('sheet-open');
  document.getElementById('btn-cloud').setAttribute('aria-expanded', 'true');
  for (const id of ['appHeader', 'appMain']) document.getElementById(id).inert = true;
  renderCloud();
  if (activeCloud() && syncState === 'error' && navigator.onLine !== false) probeCloud();   // хмара могла вже ожити
  if (globalThis.history && history.pushState) { try { history.pushState({ cloudSheet: true }, ''); } catch (e) { /* без історії: хрестик і затемнення */ } }
  focusEl(document.getElementById('btn-cloud-close'));
}
function closeCloudSheet({ fromHistory = false } = {}) {
  if (!sheetOpen) return false;
  if (deleting || revoking) {                          // поки видаляється акаунт чи дані, панель лишається відкритою
    if (fromHistory && globalThis.history && history.pushState) { try { history.pushState({ cloudSheet: true }, ''); } catch (e) { /* без історії */ } }
    return true;
  }
  sheetOpen = false;
  if (deleteStep) { deleteStep = null; resetDeleteForm(); }
  if (revokeStep) { revokeStep = null; showRevokeError(); }
  setSwitch('healthConsent', false); renderConsentSwitch();
  cancelPending();                                     // панель закрили, не вибравши, — профіль лишається локальним
  sheetEl().classList.add('hidden');
  document.getElementById('cloudBackdrop').classList.add('hidden');
  document.getElementById('app-body').classList.remove('sheet-open');
  document.getElementById('btn-cloud').setAttribute('aria-expanded', 'false');
  for (const id of ['appHeader', 'appMain']) document.getElementById(id).inert = false;
  if (!fromHistory && globalThis.history && history.state && history.state.cloudSheet) { try { history.back(); } catch (e) { /* немає історії */ } }
  focusEl(document.getElementById('btn-cloud'));
  return true;
}
document.getElementById('btn-cloud').addEventListener('click', openCloudSheet);
document.getElementById('btn-cloud-close').addEventListener('click', () => closeCloudSheet());
document.getElementById('cloudBackdrop').addEventListener('click', () => closeCloudSheet());
window.addEventListener('popstate', () => closeCloudSheet({ fromHistory: true }));
window.salaryBack = () => answerAsk(false) || closeCloudSheet();   // true — «Назад» щось закрив; false — звичайна дія Android
document.addEventListener('keydown', e => {
  if (askResolve) { if (e.key === 'Escape') answerAsk(false); return; }
  if (!sheetOpen) return;
  if (e.key === 'Escape') { closeCloudSheet(); return; }
  if (e.key !== 'Tab') return;                             // фокус не виходить за межі панелі
  const items = [...sheetEl().querySelectorAll('button, input, a[href]')].filter(el => !el.closest('.hidden') && !el.disabled);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

/* Стан хмари для іконки й панелі — активного профілю: локальний — 'out'; підключений і синхронізовано — 'ok';
   немає мережі, помилка чи завершений сеанс — 'off'. */
let syncState = null;            // null (локальний профіль) | 'pending' | 'ok' | 'error'
let lastSyncAt = 0;
function markSync(ok, uid) {
  if (!uid || cloudUid() !== uid) return;               // відповідь іншого профілю
  syncState = ok ? 'ok' : 'error';
  if (ok) lastSyncAt = Date.now();
  renderCloud();
}
const cloudIconState = () => {
  const c = activeCloud();
  if (!c) return 'out';
  return navigator.onLine === false || syncState === 'error' || sessionExpired(c) ? 'off' : 'ok';
};
function renderCloud() {
  const t = dict[currentLang], state = cloudIconState();
  const c = activeCloud(), expired = sessionExpired(c), name = profileLabel(activeProfile(profiles));
  const view = pending ? 'merge' : !c || (expired && !deleting && !revoking) ? 'auth' : deleteStep === c.uid ? 'delete'
    : revokeStep === c.uid ? 'revoke' : consentNeeded(c) ? 'consent' : 'sync';
  document.getElementById('btn-cloud').setAttribute('data-state', state);
  document.getElementById('auth-container').classList.toggle('hidden', view !== 'auth');
  document.getElementById('sync-container').classList.toggle('hidden', view !== 'sync');
  document.getElementById('merge-container').classList.toggle('hidden', view !== 'merge');
  document.getElementById('delete-container').classList.toggle('hidden', view !== 'delete');
  document.getElementById('cloudSheet').setAttribute('aria-labelledby', { auth: 'cloudOutTitle', sync: 'cloudInTitle', merge: 'cloudMergeTitle', delete: 'deleteTitle', consent: 'consentTitle', revoke: 'revokeTitle' }[view]);
  document.getElementById('revoke-container').classList.toggle('hidden', view !== 'revoke');
  const revokeButton = document.getElementById('btn-revoke-yes');
  revokeButton.disabled = navigator.onLine === false || revoking;
  revokeButton.textContent = revoking ? t.deleteBusy : t.btnRevokeYes;
  document.getElementById('btn-revoke-cancel').disabled = revoking;
  for (const id of ['btn-revoke', 'btn-consent-revoke']) document.getElementById(id).disabled = loggingOut || consenting;
  document.getElementById('revokeOfflineHint').classList.toggle('hidden', navigator.onLine !== false);
  document.getElementById('consent-container').classList.toggle('hidden', view !== 'consent');
  renderDeleteStep(c);
  document.getElementById('cloudOutText').textContent = expired
    ? t.cloudExpired.replace('{email}', c.email).replace('{name}', name)
    : firstRun ? t.cloudOutText : t.cloudConnectText.replace('{name}', name);
  document.getElementById('btn-detach').classList.toggle('hidden', !expired);
  // Вихід копіює всі дані з хмари, тож без мережі чи відповіді хмари неможливий (disconnectProfile). Завершений сеанс —
  // не «немає відповіді»: кнопка активна, а дотик пояснює, що треба увійти ще раз.
  const offline = navigator.onLine === false;
  const noLogout = view === 'sync' && (offline || syncState === 'error');
  const noDetach = !!expired && offline;
  const noDisconnect = view === 'consent' && (offline || syncState === 'error');
  document.getElementById('btn-consent-disconnect').disabled = noDisconnect || loggingOut || consenting;
  document.getElementById('btn-consent-agree').disabled = loggingOut || consenting;
  document.getElementById('btn-consent-delete').disabled = loggingOut || consenting;
  document.getElementById('consentOfflineHint').classList.toggle('hidden', !noDisconnect);
  document.getElementById('btn-logout').disabled = noLogout || loggingOut;
  document.getElementById('btn-detach').disabled = noDetach || loggingOut;
  document.getElementById('btn-delete-account').disabled = loggingOut;
  document.getElementById('logoutOfflineHint').classList.toggle('hidden', !noLogout);
  document.getElementById('detachOfflineHint').classList.toggle('hidden', !noDetach);
  document.getElementById('logoutNote').classList.toggle('hidden', noLogout);
  document.getElementById('user-email-display').innerText = c ? c.email : '';
  document.getElementById('cloudMergeText').textContent = pending
    ? t.mergeText.replace('{N}', pending.remoteIds.size).replace('{M}', Object.keys(pending.local).length) : '';
  const el = document.getElementById('cloudSyncState');
  const locale = currentLang === 'pl' ? 'pl-PL' : 'uk-UA';
  let text = '';
  if (state === 'off') text = t.cloudNoConn;
  else if (state === 'ok' && syncState === 'ok' && lastSyncAt) {
    const at = new Date(lastSyncAt), today = new Date().toDateString() === at.toDateString();
    const time = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    text = t.cloudSynced.replace('{time}', today ? time : `${at.toLocaleDateString(locale)} ${time}`);
  } else if (state === 'ok') text = t.cloudPending;
  el.textContent = text;
  el.classList.toggle('ok', state === 'ok' && syncState === 'ok');
}
/* Крок «Видалити акаунт»: заголовок з email, стан кнопок (без мережі видалити не можна). */
function renderDeleteStep(c) {
  const t = dict[currentLang], offline = navigator.onLine === false;
  document.getElementById('deleteTitle').textContent = c ? t.deleteTitle.replace('{email}', () => c.email) : '';
  const go = document.getElementById('btn-delete-forever');
  go.disabled = offline || deleting;
  go.textContent = deleting ? t.deleteBusy : t.btnDeleteForever;
  for (const id of ['btn-delete-cancel', 'btn-delete-saved', 'deleteLocalData', 'deletePassword']) document.getElementById(id).disabled = deleting;
  document.getElementById('btn-cloud-close').disabled = deleting || revoking;
  document.getElementById('btn-delete-saved').classList.toggle('hidden', !credentialsAvailable());
  document.getElementById('deleteOfflineHint').classList.toggle('hidden', !offline);
}
window.addEventListener('offline', () => renderCloud());
window.addEventListener('online', () => { renderCloud(); if (activeCloud() && syncState === 'error') probeCloud(); checkConsent(); });
/* Мережа повернулась після помилки: перевіряємо, що хмара відповідає (поля місяця не перезавантажуємо). */
async function probeCloud() {
  const c = activeCloud();
  if (!liveUser(c)) return;
  try { await withTimeout(readCloudMonths(c, getDocsFromServer), SAVE_TIMEOUT_MS()); markSync(true, c.uid); }
  catch (e) { markSync(false, c.uid); }
}

/* ВКЛАДКА «СТАТИСТИКА»: підсумки за період (цифри рахують ті самі calc.js + pit.js, що й калькулятор).
   Період: останні 3/6/12 місяців або вибрані роки. Майбутніх місяців немає: максимум — поточний.
   Джерело: локальний профіль — його guest_month_* (sourceRecords); акаунт — хмара, а без мережі локальні копії місяців. */
const DEFAULT_PERIOD = () => ({ mode: '12', years: [] });
let statsPeriod = DEFAULT_PERIOD();   // { mode: '3'|'6'|'12'|'years', years: [] }
let statsPick = null;      // вибраний на графіку стовпчик (key)
let statsToken = 0;        // відкидає застарілі відповіді при швидкому перемиканні вкладок
let statsLast = null;      // { years, stats } — щоб перемальовувати (мова, вибір стовпчика) без повторного читання даних
const statsNow = () => (TEST.now !== undefined ? new Date(TEST.now) : new Date());   // «сьогодні»; у тестах підміняється

async function renderStats({ reset = false } = {}) {
  const token = ++statsToken;
  const records = await sourceRecords({ cached: 'all' });
  if (token !== statsToken) return;
  const now = statsNow(), years = availableYears(records, now);
  if (reset) { statsPeriod = DEFAULT_PERIOD(); statsPick = null; }
  statsPeriod = normalizePeriod(statsPeriod, years, now);
  statsLast = { years, stats: collectPeriodStats(records, statsPeriod, userProfile, { premium: fullFeatures, now }) };
  paintStats();
}

function setStatsMode(mode) {
  if (!statsLast || statsPeriod.mode === mode) return;
  statsPeriod = { mode, years: statsPeriod.years }; statsPick = null;
  renderStats().catch(e => console.warn('Статистика:', e));
}

function toggleStatsYear(year) {
  if (!statsLast || statsPeriod.mode !== 'years') return;
  const set = new Set(statsPeriod.years);
  if (set.has(year)) { if (set.size > 1) set.delete(year); } else set.add(year);       // останній рік зняти не можна
  statsPeriod = { mode: 'years', years: [...set] }; statsPick = null;
  renderStats().catch(e => console.warn('Статистика:', e));
}

function paintStats() {
  if (!statsLast) return;
  const t = dict[currentLang], names = t.monthNames, { years, stats } = statsLast, { buckets, mix, totals, kind, ids, missing } = stats;
  const multiYear = new Set(ids.map(id => id.slice(0, 4))).size > 1;
  const label = (year, month) => `${names[month - 1]}${multiYear ? ' ' + year : ''}`;
  const monthLine = b => b.has
    ? `${label(b.year, b.month)}: ${t.statsGross} ${formatPLN(b.gross)} · ${t.statsNet} ${formatPLN(b.net)}`
    : `${label(b.year, b.month)}: ${t.statsNoMonth}`;
  const yearLine = b => b.has
    ? `${b.year}: ${t.statsPerMonth}: ${t.statsGross} ${formatPLN(b.gross)} · ${t.statsNet} ${formatPLN(b.net)} (${b.months} / ${b.expected} ${t.statsMonthsShort})`
    : `${b.year}: ${t.statsNoMonth}`;
  const lineOf = kind === 'year' ? yearLine : monthLine;

  // фільтр: режим, роки, підпис діапазону
  document.querySelectorAll('#periodPills .pill').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.mode === statsPeriod.mode)));
  const yearBox = document.getElementById('yearPills');
  yearBox.classList.toggle('hidden', statsPeriod.mode !== 'years');
  yearBox.replaceChildren(...years.map(y => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'pill'; btn.textContent = String(y);
    btn.setAttribute('aria-pressed', String(statsPeriod.years.includes(y)));
    btn.addEventListener('click', () => toggleStatsYear(y));
    return btn;
  }));
  const range = document.getElementById('periodRange');
  if (stats.from) {
    const f = stats.from.split('-').map(Number), l = stats.to.split('-').map(Number);
    range.textContent = `${names[f[1] - 1]} ${f[0]} – ${names[l[1] - 1]} ${l[0]}`;
  } else range.textContent = '';

  // місяці без даних у вибраному періоді (майбутніх немає за побудовою періоду)
  const missBox = document.getElementById('statsMissing');
  missBox.classList.toggle('hidden', missing.length === 0);
  document.getElementById('statsMissingTitle').textContent = `${t.statsMissingN} ${missing.length}`;
  document.getElementById('statsMissingList').replaceChildren(...missing.map(id => {
    const li = document.createElement('li'); const [y, m] = id.split('-').map(Number);
    li.textContent = `${names[m - 1]} ${y}`; return li;
  }));

  const empty = totals.count === 0;
  document.getElementById('statsEmpty').classList.toggle('hidden', !empty);
  document.getElementById('statsBody').classList.toggle('hidden', empty);
  if (empty) return;

  document.getElementById('statsIncomeTitle').textContent = kind === 'year' ? t.statsIncomeYears : t.statsIncome;
  const labels = buckets.map(b => (kind === 'year' ? String(b.year) : names[b.month - 1].slice(0, 3)));
  const subLabels = kind === 'month' && multiYear ? buckets.map((b, i) => (i === 0 || b.month === 1 ? String(b.year) : '')) : null;
  const picked = buckets.find(b => b.key === statsPick);
  if (!picked) statsPick = null;
  drawIncomeChart(document, document.getElementById('incomeChart'), buckets, {
    labels, subLabels, selected: statsPick, ariaLabel: t.statsChartAria, pickLabel: lineOf,
    onPick: key => { statsPick = key; paintStats(); }
  });
  document.getElementById('statsPick').textContent = picked ? lineOf(picked) : t.statsPickHint;

  const total = Object.values(mix).reduce((s, v) => s + v, 0);
  drawMixChart(document, document.getElementById('mixChart'), mix, { ariaLabel: t.statsMixAria, centerText: String(Math.round(total * 10) / 10), unitText: t.mixUnitCenter });
  drawMixLegend(document, document.getElementById('mixLegend'), mix,
    { regular: t.mixRegular, night: t.mixNight, overtime: t.mixOvertime, vacation: t.mixVacation, l4: t.mixL4, excused: t.mixExcused }, { unit: t.mixUnit });

  document.getElementById('statsGrossVal').textContent = formatPLN(totals.gross);
  document.getElementById('statsNetVal').textContent = formatPLN(totals.net);
  document.getElementById('statsAvgVal').textContent = formatPLN(totals.avgNet);
  document.getElementById('statsBestVal').textContent = totals.best ? `${label(totals.best.year, totals.best.month)} · ${formatPLN(totals.best.net)}` : '-';
  document.getElementById('statsCountVal').textContent = `${totals.count} / ${totals.expected}`;
}

document.querySelectorAll('#periodPills .pill').forEach(btn => btn.addEventListener('click', () => setStatsMode(btn.dataset.mode)));


/* РЕЗЕРВНА КОПІЯ («Параметри»; формат і перевірки — js/backup.js). Збереження: вибір «усі / поточний» і попередження →
   файл (Android — «Зберегти на телефон» або «Поділитися», у браузері — завантаження). Відновлення: файл → перевірка → перегляд → «Додати як нові
   профілі» або, після окремого підтвердження, «Замінити всі дані». До цієї кнопки на телефоні нічого не змінюється.
   Нагадувань про копію немає. */
const backup = { loaded: null, step: null, note: null, busy: false };   // loaded — перевірений вміст вибраного файла
const backupEl = id => document.getElementById(id);

function renderBackup() {
  const t = dict[currentLang], b = backup;
  const only = backupEl('backupOnlyCurrent').getAttribute('aria-checked') === 'true';
  for (const [id, step] of [['backupSave', 'save'], ['backupPreview', 'preview'], ['backupConfirm', 'confirm']]) backupEl(id).classList.toggle('hidden', b.step !== step);
  backupEl('backupScopeState').textContent = only ? `${t.backupOne}: ${profileLabel(activeProfile(profiles))}` : t.backupAll;
  const cloud = (only ? [activeProfile(profiles)] : profiles.list).filter(p => p.cloud).map(profileLabel);
  backupEl('backupCloudNote').classList.toggle('hidden', !cloud.length);
  backupEl('backupCloudNote').textContent = cloud.length ? t.backupCloudNote.replace('{names}', () => cloud.join(', ')) : '';
  if (b.loaded) {
    const s = backupSummary(b.loaded);
    backupEl('backupSummary').textContent = t.backupSummary.replace('{profiles}', s.profiles).replace('{months}', s.months);
    backupEl('backupNames').textContent = t.backupNames.replace('{names}', () => s.names.join(', '));
  }
  const toPhone = canSaveToPhone();            // лише в застосунку; у браузері одна кнопка — завантаження
  backupEl('btn-backup-phone').classList.toggle('hidden', !toPhone);
  backupEl('btn-backup-do').classList.toggle('primary', !toPhone);
  backupEl('btn-backup-do').textContent = isNativeApp() ? t.btnBackupShare : t.btnBackupFile;
  backupEl('btn-backup-apply').textContent = switchOn('backupReplace') ? t.btnBackupReplace : t.btnBackupAdd;
  const message = backupEl('backupMessage');
  message.classList.toggle('hidden', !b.note);
  message.classList.toggle('error', !!b.note?.error);
  message.textContent = b.note ? b.note.parts.map(([key, values = {}]) => Object.entries(values)
    .reduce((text, [name, value]) => text.replace(`{${name}}`, () => value), t[key])).join(' ') : '';
}

/* Новий крок (null — усе згорнуто) і повідомлення під ним; поза кроками вибраний файл забувається. */
function showBackup(step, note = null) {
  const b = backup;
  b.step = step; b.note = note;
  if (!step) b.loaded = null;
  renderBackup();
}
const backupError = key => showBackup(null, { parts: [[key]], error: true });

/* toPhone — «Зберегти на телефон»; інакше «Поділитися» (застосунок) чи завантаження (браузер). */
async function saveBackupFile(toPhone) {
  const b = backup;
  if (b.busy) return;
  b.busy = true;
  try {
    const scope = switchOn('backupOnlyCurrent') ? 'profile' : 'all', now = new Date();
    let made;
    try {
      made = buildBackup(localStorage, { scope, profileId: profiles.active, appVersion: globalThis.APP_VERSION || '', now, autoName: dict[currentLang].profileDefaultName });
    } catch (e) { return backupError('backupSaveErr'); }
    const left = made.skipped.length ? [['backupSkipped', { names: made.skipped.join(', ') }]] : [];
    if (!made.backup.profiles.length) return showBackup(null, { parts: [['backupNothing'], ...left], error: true });
    const file = backupFileName(made.backup, now), text = JSON.stringify(made.backup, null, 1);
    if (byteLength(text) > MAX_BYTES) return backupError('backupSaveErr');     // такий файл не прийняло б відновлення
    if (toPhone) {
      const result = await saveTextFile(file, text);
      if (result === 'cancelled') return showBackup(b.loaded ? 'preview' : null);
      if (result !== 'saved') return backupError('backupPhoneErr');
    } else if (isNativeApp()) {
      await cleanSharedFiles(isBackupFileName);
      const result = await shareTextFile(file, text);
      if (result === 'cancelled') return showBackup(b.loaded ? 'preview' : null);
      if (result !== 'shared') return backupError('backupSaveErr');
    } else {
      try { downloadTextFile(file, text); } catch (e) { return backupError('backupSaveErr'); }
    }
    // «Спершу зберегти копію» перед заміною: після збереження — знову перегляд вибраного файла
    const done = toPhone ? ['backupSaved'] : ['backupDone', { file }];     // шлях вибраного місця система не повідомляє
    showBackup(b.loaded ? 'preview' : null, { parts: [done, ...left] });
  } finally { b.busy = false; }
}

/* Звичайне завантаження в браузері: <a download> з Blob (CSP для цього не змінюється). */
function downloadTextFile(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', name);
  appBody.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function readBackupFile() {
  const input = backupEl('backupFile'), file = input.files && input.files[0];
  if (!file) return;
  showBackup(null);
  let text;
  try {
    if (file.size > MAX_BYTES) return backupError('backupErrSize');       // великий файл навіть не читаємо
    text = await file.text();
  } catch (e) { return backupError('backupErrRead'); }
  finally { input.value = ''; }                                          // той самий файл можна вибрати ще раз
  const parsed = parseBackup(text);
  if (!parsed.ok) return backupError(`backupErr${parsed.error[0].toUpperCase()}${parsed.error.slice(1)}`);
  backup.loaded = parsed.backup;
  setSwitch('backupReplace', false);
  showBackup('preview');
}

async function applyBackup(replace) {
  const b = backup, loaded = b.loaded;
  if (!loaded || b.busy || firstRun) return;
  if (busyApp || pending || leaving) return showToast(dict[currentLang].backupBusy);
  // незбережений місяць підключеного профілю записується так само, як перед перемиканням профілю
  if (monthDirty() && !(await saveBeforeLeaving({ canSkip: true }))) return;
  if (b.loaded !== loaded || b.busy || busyApp || pending) return;
  b.busy = true;
  try {
    const options = { suffix: dict[currentLang].backupSuffix };
    let result;
    try { result = replace ? importReplace(localStorage, loaded, options) : importAsNew(localStorage, loaded, options); }
    catch (e) { return backupError('backupErrWrite'); }
    setUserMinWages(readUserMinWages(localStorage));
    const parts = [[replace ? 'backupReplaced' : 'backupAdded', { n: result.added }]];
    if (result.keptWages?.length) parts.push(['backupKeptWages', { years: result.keptWages.join(', ') }]);
    showBackup(null, { parts });
    if (replace) { consentMissing.clear(); consentPrompted.clear(); }
    carryInWarned.clear();
    renderMinWageSettings();
    await applyProfiles(readProfiles(localStorage), { force: true });     // перемальовуємо все без перезапуску
  } finally { b.busy = false; }
}

backupEl('btn-backup-save').addEventListener('click', () => { setSwitch('backupOnlyCurrent', false); showBackup('save'); });
backupEl('backupOnlyCurrent').addEventListener('click', () => { setSwitch('backupOnlyCurrent', !switchOn('backupOnlyCurrent')); renderBackup(); });
backupEl('btn-backup-phone').addEventListener('click', () => saveBackupFile(true));
backupEl('btn-backup-do').addEventListener('click', () => saveBackupFile(false));
backupEl('btn-backup-save-cancel').addEventListener('click', () => showBackup(backup.loaded ? 'preview' : null));
backupEl('btn-backup-restore').addEventListener('click', () => { showBackup(null); backupEl('backupFile').click(); });
backupEl('backupFile').addEventListener('change', readBackupFile);
backupEl('backupReplace').addEventListener('click', () => { setSwitch('backupReplace', !switchOn('backupReplace')); renderBackup(); });
backupEl('btn-backup-apply').addEventListener('click', () => (switchOn('backupReplace') ? showBackup('confirm') : applyBackup(false)));
backupEl('btn-backup-cancel').addEventListener('click', () => showBackup(null));
backupEl('btn-backup-first').addEventListener('click', () => { setSwitch('backupOnlyCurrent', false); showBackup('save'); });
backupEl('btn-backup-replace-yes').addEventListener('click', () => applyBackup(true));
backupEl('btn-backup-replace-no').addEventListener('click', () => showBackup('preview'));

// Повідомлення про нову версію: js/sw-register.js диспатчить подію, коли новий service worker перейняв керування
const updateBanner = document.getElementById('update-banner');
window.addEventListener('salary:update-ready', () => updateBanner.classList.remove('hidden'));
document.getElementById('btn-update').addEventListener('click', () => location.reload());
document.getElementById('btn-update-later').addEventListener('click', () => updateBanner.classList.add('hidden'));
setUserMinWages(readUserMinWages(localStorage));        // до першого розрахунку
setTheme(localStorage.getItem('theme') || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
window.setLang(currentLang);
switchPage(1);
if (firstRun) setFirstRun(true);
showActiveProfile().finally(() => initCloud());
cleanSharedFiles(isBackupFileName);                    // копії, віддані раніше через «Поділитися»

/* --- СВАЙП-НАВІГАЦІЯ МІЖ ВІКНАМИ --- */
let touchStartX = 0, touchStartY = 0;
const swipeThreshold = 50; // Мінімальна довжина свайпу в пікселях

document.addEventListener('touchstart', e => {
  // Ігноруємо свайпи на полях вводу, селекторах та нижній панелі вкладок
  if (sheetOpen || askResolve || firstRun || e.target.closest('input, select, button, .tabs, .ctl, .prof-strip, .segmented, .sheet, .seg, .chart-host')) return;
  touchStartX = e.changedTouches[0].screenX;
  touchStartY = e.changedTouches[0].screenY;
}, { passive: true });

document.addEventListener('touchend', e => {
  if (sheetOpen || askResolve || firstRun || e.target.closest('input, select, button, .tabs, .ctl, .prof-strip, .segmented, .sheet, .seg, .chart-host')) return;
  const touchEndX = e.changedTouches[0].screenX;
  const touchEndY = e.changedTouches[0].screenY;
  const dx = touchEndX - touchStartX;
  const dy = touchEndY - touchStartY;
  // Перевіряємо, чи рух був горизонтальним і чи перевищив поріг спрацьовування
  if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > swipeThreshold) {
    if (dx < 0) {
      // Свайп вліво -> Наступна сторінка (до 5)
      if (currentActivePage < 5) switchPage(currentActivePage + 1);
    } else {
      // Свайп вправо -> Попередня сторінка (до 1)
      if (currentActivePage > 1) switchPage(currentActivePage - 1);
    }
  }
}, { passive: true });
