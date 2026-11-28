/* Підготовка релізу (feature/release-prep): appId у Gradle й Capacitor збігаються, версія, підпис без секретів у git,
   заставка core-splashscreen без старих splash PNG. Статична перевірка: збірку й вигляд перевіряють Gradle і телефон. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (!existsSync(join(root, 'android'))) {                  // у копії сайту Android-частини немає
  console.log('OK: реліз — пропущено (немає android/)');
  process.exit(0);
}
const read = p => readFileSync(join(root, p), 'utf8');
const MAIN = 'android/app/src/main';
const RES = `${MAIN}/res`;
const APP_ID = 'com.savoj.salaryFG';
const gradle = read('android/app/build.gradle');

// ---------- 1. appId ----------
const applicationIds = [...gradle.matchAll(/applicationId\s+"([^"]+)"/g)].map(m => m[1]);
assert.deepEqual(applicationIds, [APP_ID]);
assert.equal(JSON.parse(read('capacitor.config.json')).appId, applicationIds[0], 'capacitor.config і applicationId збігаються');
const strings = read(`${RES}/values/strings.xml`);
for (const name of ['package_name', 'custom_url_scheme']) assert.ok(strings.includes(`<string name="${name}">${APP_ID}</string>`), name);
// namespace і Java-пакет лишаються старими (файли не переносяться)
assert.match(gradle, /namespace\s*=\s*"com\.savoj\.salary"/);
for (const f of ['MainActivity', 'CredentialsPlugin', 'SaveFilePlugin']) assert.match(read(`${MAIN}/java/com/savoj/salary/${f}.java`), /^package com\.savoj\.salary;/, f);

// ---------- 2. Версія ----------
const sandbox = { self: {} };
vm.runInNewContext(read('js/version.js'), sandbox);
assert.equal(gradle.match(/versionName\s+"([^"]+)"/)[1], sandbox.self.APP_VERSION, 'versionName = APP_VERSION');
assert.ok(Number(gradle.match(/versionCode\s+(\d+)/)[1]) >= 2, 'versionCode');

// ---------- 3. Підпис: паролі лише з файла поза git ----------
assert.ok(gradle.includes("rootProject.file('keystore.properties')") && /signingConfig signingConfigs\.release/.test(gradle));
assert.ok(!/^\s*(storePassword|keyPassword|keyAlias)\s*=?\s*["']/m.test(gradle),'у build.gradle немає вписаних паролів і alias');
const ignored = read('.gitignore').split(/\r?\n/);
for (const line of ['keystore.properties', '*.jks', '*.keystore']) assert.ok(ignored.includes(line), `.gitignore без ${line}`);

// ---------- 4. Заставка ----------
const dirs = readdirSync(join(root, RES));
for (const dir of dirs) for (const file of readdirSync(join(root, RES, dir))) assert.ok(!/^splash\./.test(file), `стара заставка: ${dir}/${file}`);
for (const dir of dirs) for (const file of readdirSync(join(root, RES, dir)).filter(f => f.endsWith('.xml'))) {
  assert.ok(!/@drawable\/splash\b/.test(read(`${RES}/${dir}/${file}`)), `${dir}/${file}: посилання на видалену заставку`);
}
const launch = read(`${RES}/values/styles.xml`).match(/<style name="AppTheme\.NoActionBarLaunch" parent="Theme\.SplashScreen">([\s\S]*?)<\/style>/)[1];
for (const [name, value] of [['windowSplashScreenBackground', '@color/splash_background'], ['windowSplashScreenAnimatedIcon', '@drawable/ic_launcher_foreground'], ['postSplashScreenTheme', '@style/AppTheme.NoActionBar']]) {
  assert.ok(launch.includes(`<item name="${name}">${value}</item>`), name);
}
assert.match(read(`${RES}/values/colors.xml`), /<color name="splash_background">#0F1D3D<\/color>/);
assert.match(read(`${MAIN}/AndroidManifest.xml`), /android:theme="@style\/AppTheme\.NoActionBarLaunch"/);
const activity = read(`${MAIN}/java/com/savoj/salary/MainActivity.java`);
const install = activity.indexOf('SplashScreen.installSplashScreen(this);');
assert.ok(install > 0 && install < activity.indexOf('super.onCreate('), 'installSplashScreen() до super.onCreate');
assert.match(gradle, /implementation "androidx\.core:core-splashscreen:\$coreSplashScreenVersion"/);

console.log(`OK: реліз (appId ${APP_ID}, versionName ${sandbox.self.APP_VERSION}, підпис із keystore.properties поза git, заставка без старих PNG)`);
