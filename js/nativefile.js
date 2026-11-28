/* Віддати файл копії з Android-застосунку, без дозволів на сховище: «Поділитися» (плагіни @capacitor/filesystem — запис
   у кеш застосунку — і @capacitor/share) або «Зберегти на телефон» (власний плагін SalarySaveFile, SaveFilePlugin.java:
   системне вікно «Зберегти як…»). Лише коли Capacitor.isNativePlatform(): на сайті й у браузері плагіни не
   викликаються (там файл віддається звичайним завантаженням, js/app.js).
   Файл не видаляється одразу після вікна «Поділитися»: застосунок-отримувач може ще читати його. Старі копії прибирає
   cleanSharedFiles() — під час запуску й перед наступним збереженням. */

const CACHE_DIR = 'CACHE';

const capacitor = () => (globalThis.Capacitor?.isNativePlatform?.() ? globalThis.Capacitor : null);
export const isNativeApp = () => !!capacitor();

const saver = () => {
  const p = capacitor()?.Plugins?.SalarySaveFile;
  return typeof p?.save === 'function' ? p : null;
};
export const canSaveToPhone = () => !!saver();

/* Місце обирає користувач у вікні системи. → 'saved' | 'cancelled' | 'error'. Не кидає. */
export async function saveTextFile(name, text) {
  const p = saver();
  if (!p) return 'error';
  try {
    const r = await p.save({ name, text });
    return r?.saved === true ? 'saved' : r?.cancelled === true ? 'cancelled' : 'error';
  } catch (e) {
    return 'error';
  }
}

/* Прибирає з кешу раніше віддані файли (matches — чи це наш файл). Не кидає. */
export async function cleanSharedFiles(matches) {
  const fs = capacitor()?.Plugins?.Filesystem;
  if (!fs?.readdir) return;
  try {
    const { files } = await fs.readdir({ path: '', directory: CACHE_DIR });
    for (const f of files || []) {
      const name = typeof f === 'string' ? f : f?.name;
      if (matches(name)) await fs.deleteFile({ path: name, directory: CACHE_DIR });
    }
  } catch (e) { /* кеш очистить система */ }
}

/* → 'shared' | 'cancelled' | 'error'. Не кидає. Вміст файла в журнал не пишеться. */
export async function shareTextFile(name, text, { title = name } = {}) {
  const { Filesystem, Share } = capacitor()?.Plugins || {};
  if (!Filesystem?.writeFile || !Share?.share) return 'error';
  try {
    const { uri } = await Filesystem.writeFile({ path: name, data: text, directory: CACHE_DIR, encoding: 'utf8' });
    await Share.share({ title, dialogTitle: title, files: [uri] });
    return 'shared';
  } catch (e) {
    return /cancel/i.test(e?.message || '') ? 'cancelled' : 'error';
  }
}
