/* Віддати файл копії з Android-застосунку: плагіни @capacitor/filesystem (запис у кеш застосунку) і @capacitor/share (вікно
   «Поділитися»), без дозволів на сховище. Лише коли Capacitor.isNativePlatform(): на сайті й у браузері плагіни не
   викликаються (там файл віддається звичайним завантаженням, js/app.js).
   Файл не видаляється одразу після вікна «Поділитися»: застосунок-отримувач може ще читати його. Старі копії прибирає
   cleanSharedFiles() — під час запуску й перед наступним збереженням. */

const CACHE_DIR = 'CACHE';

const capacitor = () => (globalThis.Capacitor?.isNativePlatform?.() ? globalThis.Capacitor : null);
export const isNativeApp = () => !!capacitor();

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
