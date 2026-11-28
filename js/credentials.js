/* Менеджер паролів Android (Google Password Manager) через власний плагін SalaryCredentials (Android Credential Manager,
   CredentialsPlugin.java). Є лише в Android-застосунку: на сайті й у браузері credentialsAvailable() = false, а решта
   функцій нічого не робить. Пароль тут лише передається: не зберігається й не пишеться в журнал. */

function plugin() {
  const cap = globalThis.Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  const p = cap.Plugins?.SalaryCredentials;
  return p && typeof p.get === 'function' && typeof p.save === 'function' ? p : null;
}

export const credentialsAvailable = () => !!plugin();

/* Вибір збереженого запису у вікні системи.
   → { id, password } | { cancelled: true } | { none: true } | { error: true } (недоступно чи збій). Не кидає. */
export async function getSavedLogin() {
  const p = plugin();
  if (!p) return { error: true };
  try {
    const r = await p.get();
    if (r?.cancelled) return { cancelled: true };
    if (r?.none) return { none: true };
    return r?.id && r?.password ? { id: r.id, password: r.password } : { error: true };
  } catch (e) {
    return { error: true };
  }
}

/* Просить Android запропонувати «Зберегти пароль?». Відмова чи збій на вхід не впливають. → true, якщо збережено. */
export async function offerSaveLogin(id, password) {
  const p = plugin();
  if (!p || !id || !password) return false;
  try {
    return (await p.save({ id, password }))?.saved === true;
  } catch (e) {
    return false;
  }
}
