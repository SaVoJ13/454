/* Резервна копія: файл JSON з даними профілів. Чистий модуль без DOM і Firebase, сховище передається параметром.

   Формат: { format: 'salary-backup', version: 1, appVersion, createdAt, scope: 'all' | 'profile',
             profiles: [ { id, name, data: { '<ключ>': '<значення-рядок>' } } ] }

   БІЛИЙ СПИСОК ключів data (інше не експортується й не приймається):
     guest_month_YYYY-MM — збережений місяць профілю;
     user_profile_guest  — налаштування профілю (ставка, вік до 26, PPK, відрахування);
     user_min_wages      — мінімалка, введена вручну (спільна для пристрою, тому йде в кожен профіль файла).
   Ніколи не йдуть у файл: прив'язка до хмари (cloud: uid, email, appName), сеанси й токени Firebase, копії хмарних даних
   (cloud_month_*, user_profile_<uid>), згоди (health_consent_*, health_revoke_*), known_emails, lang, theme, підказки.
   Підключений до хмари профіль віддає лише те, що лежить у його власних ключах на телефоні; імпортований — завжди локальний. */

import { PROFILES_KEY, NAME_MAX, readProfiles, ensureProfiles, hasLocalProfileData, displayName, checkName, profileStorage, profileKeys, isProfileKeyName } from './profiles.js';
import { USER_MIN_WAGES_KEY, MIN_WAGE_MIN, MIN_WAGE_MAX, readUserMinWages } from './minwage.js';

export const BACKUP_FORMAT = 'salary-backup';
export const BACKUP_VERSION = 1;
export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_PROFILES = 50;
export const MAX_KEYS = 700;                    // ключів в одному профілі (понад 50 років місяців)
export const MAX_VALUE = 20000;                 // символів в одному значенні
const FILE_PREFIX = 'prognoza-kopia';

const SETTINGS_KEY = 'user_profile_guest';
const MONTH_KEY = /^guest_month_\d{4}-(0[1-9]|1[0-2])$/;
export const isBackupKey = key => key === SETTINGS_KEY || key === USER_MIN_WAGES_KEY || MONTH_KEY.test(key);
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const SECRET_FIELDS = ['email', 'password', 'deletePassword', 'healthConsent', 'cloud'];   // у даних профілю їх не має бути

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
/* JSON.parse, що відхиляє небезпечні імена на будь-якій глибині (кидає). */
const safeParse = text => JSON.parse(text, (key, value) => { if (FORBIDDEN.has(key)) throw new Error('forbidden-key'); return value; });

/* Значення ключа білого списку: рядок із JSON-об'єктом допустимого розміру; мінімалка — лише роки з допустимими сумами. */
function validValue(key, value) {
  if (typeof value !== 'string' || value.length > MAX_VALUE) return false;
  let data;
  try { data = safeParse(value); } catch (e) { return false; }
  if (!isObject(data)) return false;
  if (key !== USER_MIN_WAGES_KEY) return !SECRET_FIELDS.some(f => Object.hasOwn(data, f));
  return Object.entries(data).every(([year, sum]) => /^\d{4}$/.test(year) && Number.isFinite(sum) && sum >= MIN_WAGE_MIN && sum <= MIN_WAGE_MAX);
}

/* Значення з телефона для файла: службові поля прибираються (без них значення лишається побайтово тим самим);
   пошкоджений запис — null (такий не прийняв би імпорт, а застосунок його й сам не читає). */
function exportValue(key, raw) {
  let value = raw;
  try {
    const data = safeParse(raw);
    if (isObject(data) && SECRET_FIELDS.some(f => Object.hasOwn(data, f))) {
      for (const f of SECRET_FIELDS) delete data[f];
      value = JSON.stringify(data);
    }
  } catch (e) { return null; }
  return validValue(key, value) ? value : null;
}

/* Файл копії. scope 'all' — усі профілі, 'profile' — лише profileId. autoName — назва профілів без власної назви.
   → { backup, skipped: [назви без даних на телефоні], cloud: [назви підключених до хмари] }. Сховище лише читається. */
export function buildBackup(storage, { scope = 'all', profileId, appVersion = '', now = new Date(), autoName = '' } = {}) {
  const state = readProfiles(storage);
  const chosen = !state ? [] : scope === 'profile' ? state.list.filter(p => p.id === profileId) : state.list;
  const wages = readUserMinWages(storage);
  const profiles = [], skipped = [], cloud = [];
  for (const p of chosen) {
    const name = displayName(p, autoName);
    if (p.cloud) cloud.push(name);
    const own = profileStorage(storage, p.id), data = {};
    const keys = Array.from({ length: own.length }, (_, i) => own.key(i)).filter(isBackupKey).sort();
    for (const key of keys) {
      const value = exportValue(key, own.getItem(key));
      if (value !== null) data[key] = value;
    }
    if (!Object.keys(data).length) { skipped.push(name); continue; }
    if (Object.keys(wages).length) data[USER_MIN_WAGES_KEY] = JSON.stringify(wages);
    profiles.push({ id: p.id, name, data });
  }
  return { backup: { format: BACKUP_FORMAT, version: BACKUP_VERSION, appVersion, createdAt: now.toISOString(), scope, profiles }, skipped, cloud };
}

const PL_LETTERS = { ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' };
const slug = text => String(text).toLowerCase().replace(/[ąćęłńóśźż]/g, c => PL_LETTERS[c]).replace(/[^a-z0-9]+/g, '');

/* prognoza-kopia-YYYY-MM-DD.json; для одного профілю — з його назвою латиницею, а якщо латинських літер немає — з id. */
export function backupFileName(backup, now = new Date()) {
  const two = n => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const one = backup.scope === 'profile' && backup.profiles[0];
  const tag = one ? `-${slug(one.name) || slug(one.id) || 'profil'}` : '';
  return `${FILE_PREFIX}${tag}-${date}.json`;
}
export const isBackupFileName = name => typeof name === 'string' && name.startsWith(`${FILE_PREFIX}-`) && name.endsWith('.json');

export const byteLength = text => new TextEncoder().encode(text).length;

const onlyKeys = (obj, allowed) => Object.keys(obj).every(k => allowed.includes(k));

/* Сувора перевірка тексту файла. Нічого не записує.
   → { ok: true, backup } або { ok: false, error: 'size' | 'json' | 'format' | 'version' | 'invalid' | 'empty' }. */
export function parseBackup(text) {
  const fail = error => ({ ok: false, error });
  if (typeof text !== 'string') return fail('json');
  if (text.length > MAX_BYTES || byteLength(text) > MAX_BYTES) return fail('size');
  let file;
  try { file = safeParse(text.replace(/^﻿/, '')); } catch (e) { return fail(e.message === 'forbidden-key' ? 'invalid' : 'json'); }
  if (!isObject(file) || file.format !== BACKUP_FORMAT) return fail('format');
  if (file.version !== BACKUP_VERSION) return fail('version');
  if (!onlyKeys(file, ['format', 'version', 'appVersion', 'createdAt', 'scope', 'profiles'])) return fail('invalid');
  if (typeof file.appVersion !== 'string' || typeof file.createdAt !== 'string' || !['all', 'profile'].includes(file.scope) || !Array.isArray(file.profiles)) return fail('invalid');
  if (!file.profiles.length) return fail('empty');
  if (file.profiles.length > MAX_PROFILES || (file.scope === 'profile' && file.profiles.length !== 1)) return fail('invalid');
  const ids = new Set(), profiles = [];
  for (const p of file.profiles) {
    if (!isObject(p) || !onlyKeys(p, ['id', 'name', 'data'])) return fail('invalid');
    if (typeof p.id !== 'string' || !/^[a-z0-9]{1,20}$/.test(p.id) || ids.has(p.id)) return fail('invalid');
    if (typeof p.name !== 'string' || !p.name.trim() || [...p.name.trim()].length > NAME_MAX) return fail('invalid');
    if (!isObject(p.data)) return fail('invalid');
    const keys = Object.keys(p.data);
    if (keys.length > MAX_KEYS) return fail('invalid');
    if (!keys.some(k => k !== USER_MIN_WAGES_KEY)) return fail('empty');
    if (!keys.every(k => isBackupKey(k) && validValue(k, p.data[k]))) return fail('invalid');
    ids.add(p.id);
    profiles.push({ id: p.id, name: p.name.trim(), data: { ...p.data } });
  }
  return { ok: true, backup: { ...file, profiles } };
}

/* Попередній перегляд: скільки профілів і місяців (сума по профілях) та назви. */
export function backupSummary(backup) {
  const months = backup.profiles.reduce((sum, p) => sum + Object.keys(p.data).filter(k => MONTH_KEY.test(k)).length, 0);
  return { profiles: backup.profiles.length, months, names: backup.profiles.map(p => p.name) };
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
function freshId(storage, taken, random) {
  for (;;) {
    let id = 'p';
    for (let i = 0; i < 6; i++) id += ID_CHARS[Math.floor(random() * ID_CHARS.length) % ID_CHARS.length];
    if (!taken.has(id) && !profileKeys(storage, id).length) return id;       // не займаємо й «бездомні» ключі
  }
}

/* Записи нових профілів: нові id, назва без повторів (зайнята — з suffix, далі з номером). data — ключі профілю файла. */
function newEntries(storage, list, profiles, { suffix, random, now }) {
  const taken = new Set([...list.map(p => p.id), ...profiles.map(p => p.id)]);   // і id з файла не повторюємо
  const state = { list: [...list] }, added = [];
  for (const p of profiles) {
    let checked = checkName(state, p.name);
    for (let n = 1; !checked.ok; n++) {
      const tail = n === 1 ? ` (${suffix})` : ` (${suffix} ${n})`;
      checked = checkName(state, [...p.name].slice(0, NAME_MAX - [...tail].length).join('').trim() + tail);
    }
    const id = freshId(storage, taken, random);
    taken.add(id);
    const entry = checked.autoName
      ? { id, name: '', createdAt: now.toISOString(), autoName: true }
      : { id, name: checked.name, createdAt: now.toISOString() };
    state.list.push(entry);
    added.push({ entry, data: p.data });
  }
  return added;
}

const profileWrites = (added, changes) => {
  for (const { entry, data } of added) {
    for (const [key, value] of Object.entries(data)) if (isProfileKeyName(key)) changes.set(`prof_${entry.id}__${key}`, value);
  }
};
/* Мінімалка з усіх профілів файла; рік, указаний кілька разів, — із першого профілю. */
const fileWages = profiles => profiles.reduceRight((all, p) => ({ ...all, ...(p.data[USER_MIN_WAGES_KEY] ? JSON.parse(p.data[USER_MIN_WAGES_KEY]) : {}) }), {});

/* Застосовує всі зміни (ключ → значення або null = видалити) разом: помилка запису повертає попередній стан і кидається далі. */
function applyChanges(storage, changes) {
  const before = new Map([...changes.keys()].map(key => [key, storage.getItem(key)]));
  const write = map => {
    for (const [key, value] of map) if (value === null) storage.removeItem(key);      // спершу звільняємо місце
    for (const [key, value] of map) if (value !== null) storage.setItem(key, value);
  };
  try { write(changes); }
  catch (error) {
    for (const key of changes.keys()) storage.removeItem(key);
    write(before);
    throw error;
  }
}

/* «Додати як нові профілі»: жоден наявний ключ профілю не перезаписується, активний профіль лишається. Мінімалка з файла
   додається лише для років, яких на телефоні немає. backup — результат parseBackup.
   → { state, added: кількість, keptWages: [роки, для яких лишено іншу телефонну суму] }. Кидає лише при збої запису. */
export function importAsNew(storage, backup, { suffix = 'копія', random = Math.random, now = new Date() } = {}) {
  let current = readProfiles(storage);
  if (!current && hasLocalProfileData(storage)) current = ensureProfiles(storage, now);
  const added = newEntries(storage, current ? current.list : [], backup.profiles, { suffix, random, now });
  const state = { active: current ? current.active : added[0].entry.id, list: [...(current ? current.list : []), ...added.map(a => a.entry)] };
  const changes = new Map();
  profileWrites(added, changes);
  const own = readUserMinWages(storage), incoming = fileWages(backup.profiles);
  const merged = { ...incoming, ...own };
  if (Object.keys(merged).length > Object.keys(own).length) changes.set(USER_MIN_WAGES_KEY, JSON.stringify(merged));
  changes.set(PROFILES_KEY, JSON.stringify(state));
  applyChanges(storage, changes);
  return { state, added: added.length, keptWages: Object.keys(incoming).filter(y => y in own && own[y] !== incoming[y]).sort() };
}

/* Усе, що «Замінити всі дані» прибирає з телефона: профілі та їхні ключі, мінімалка вручну й копії хмарних даних. Сеанси
   Firebase (IndexedDB) і позначки згоди (health_*) не чіпаються. */
const isReplacedKey = key => key === PROFILES_KEY || key === USER_MIN_WAGES_KEY || isProfileKeyName(key)
  || (key.startsWith('prof_') && isProfileKeyName(key.slice(key.indexOf('__') + 2)))
  || key.startsWith('cloud_month_') || key.startsWith('user_profile_');

/* «Замінити всі дані на пристрої»: лишаються тільки профілі з файла (локальні, з новими id), активний — перший.
   Викликати лише після підтвердження користувача. → { state, added }. Кидає лише при збої запису. */
export function importReplace(storage, backup, { suffix = 'копія', random = Math.random, now = new Date() } = {}) {
  const added = newEntries(storage, [], backup.profiles, { suffix, random, now });
  const state = { active: added[0].entry.id, list: added.map(a => a.entry) };
  const changes = new Map();
  for (let i = 0; i < storage.length; i++) { const key = storage.key(i); if (isReplacedKey(key)) changes.set(key, null); }
  profileWrites(added, changes);
  const wages = fileWages(backup.profiles);
  if (Object.keys(wages).length) changes.set(USER_MIN_WAGES_KEY, JSON.stringify(wages));
  changes.set(PROFILES_KEY, JSON.stringify(state));
  applyChanges(storage, changes);
  return { state, added: added.length };
}
