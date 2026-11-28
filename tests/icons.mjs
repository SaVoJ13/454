/* Іконка застосунку (feature/icon): файли в android/.../res і store/, XML, посилання на ресурси, розміри PNG (із заголовка
   файла), android:icon / roundIcon. Лише статична перевірка: вигляд іконки перевіряє телефон. Без залежностей. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = 'android/app/src/main';
const RES = `${MAIN}/res`;
if (!existsSync(join(root, 'android'))) {                  // у копії сайту Android-частини й store/ немає
  console.log('OK: іконка — пропущено (немає android/)');
  process.exit(0);
}
const read = p => readFileSync(join(root, p), 'utf8');
const exists = p => existsSync(join(root, p));

/* Добра сформованість: один корінь, парні теги, атрибути в лапках без повторів, оголошені префікси. Кидає. */
function checkXml(text, path) {
  const body = text.replace(/^﻿/, '').replace(/<\?xml[\s\S]*?\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
  const tag = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  const stack = [], prefixes = new Set(['xml', 'xmlns']);
  let at = 0, roots = 0;
  while (at < body.length) {
    if (body[at] !== '<') {
      const next = body.indexOf('<', at), chunk = body.slice(at, next < 0 ? body.length : next);
      assert.ok(stack.length || !chunk.trim(), `${path}: текст поза коренем`);
      at += chunk.length;
      continue;
    }
    tag.lastIndex = at;
    const m = tag.exec(body);
    assert.ok(m, `${path}: пошкоджений тег «${body.slice(at, at + 40)}»`);
    const [all, closing, name, attrs, selfClosed] = m;
    at += all.length;
    if (closing) {
      assert.ok(!attrs && !selfClosed && stack.pop() === name, `${path}: непарний </${name}>`);
      continue;
    }
    if (!stack.length) roots++;
    const names = [...attrs.matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map(a => a[1]);
    assert.equal(new Set(names).size, names.length, `${path}: повтор атрибута в <${name}>`);
    for (const n of names) if (n.startsWith('xmlns:')) prefixes.add(n.slice(6));
    for (const n of [name, ...names]) if (n.includes(':')) assert.ok(prefixes.has(n.split(':')[0]), `${path}: неоголошений префікс ${n}`);
    if (!selfClosed) stack.push(name);
  }
  assert.ok(roots === 1 && !stack.length, `${path}: має бути один закритий корінь`);
}
assert.throws(() => checkXml('<a><b></a>', 'проба'));
assert.throws(() => checkXml('<a x=1/>', 'проба'));
assert.throws(() => checkXml('<a/><b/>', 'проба'));

const pngSize = path => {
  const b = readFileSync(join(root, path));
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${path}: не PNG`);
  assert.equal(b.subarray(12, 16).toString('latin1'), 'IHDR', path);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

const LAYERS = ['background', 'foreground', 'monochrome'];
const ADAPTIVE = ['ic_launcher', 'ic_launcher_round'];
const SIZES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };

// 1. Вектори й адаптивна іконка
for (const layer of LAYERS) {
  const path = `${RES}/drawable/ic_launcher_${layer}.xml`;
  checkXml(read(path), path);
  assert.match(read(path), /<vector[\s\S]*android:viewportWidth="108"[\s\S]*android:viewportHeight="108"/, path);
}
for (const name of ADAPTIVE) {
  const path = `${RES}/mipmap-anydpi-v26/${name}.xml`, xml = read(path);
  checkXml(xml, path);
  assert.match(xml, /<adaptive-icon\s/, path);
  for (const layer of LAYERS) {
    assert.match(xml, new RegExp(`<${layer} android:drawable="@drawable/ic_launcher_${layer}"\\s*/>`), `${path}: ${layer}`);
    assert.ok(exists(`${RES}/drawable/ic_launcher_${layer}.xml`));
  }
}

// 2. PNG: запасні іконки для API 24–25 і магазинна
for (const [density, size] of Object.entries(SIZES)) {
  for (const name of ADAPTIVE) assert.deepEqual(pngSize(`${RES}/mipmap-${density}/${name}.png`), [size, size], `${density}/${name}`);
}
assert.deepEqual(pngSize('store/play-icon-512.png'), [512, 512]);
for (const f of ['icon-master', 'icon-foreground']) checkXml(read(`store/source/${f}.svg`), f);

// 3. Стандартної іконки Capacitor не лишилось; жоден уточнений каталог (drawable-v24 тощо) не перекриває нові шари
const dirs = readdirSync(join(root, RES));
for (const dir of dirs) {
  for (const file of readdirSync(join(root, RES, dir))) {
    if (file.startsWith('ic_launcher_foreground') || file.startsWith('ic_launcher_background') || file.startsWith('ic_launcher_monochrome')) {
      assert.ok(dir === 'drawable' && file.endsWith('.xml'), `зайвий варіант ресурсу: ${dir}/${file}`);
    }
    if (file.endsWith('.xml')) checkXml(read(`${RES}/${dir}/${file}`), `${dir}/${file}`);
  }
}
const sources = [`${MAIN}/AndroidManifest.xml`,
  ...dirs.flatMap(d => readdirSync(join(root, RES, d)).filter(f => f.endsWith('.xml')).map(f => `${RES}/${d}/${f}`)),
  ...readdirSync(join(root, MAIN, 'java/com/savoj/salary')).map(f => `${MAIN}/java/com/savoj/salary/${f}`)];
for (const path of sources) {
  assert.ok(!/@color\/ic_launcher_background|@mipmap\/ic_launcher_foreground|R\.color\.ic_launcher_background|R\.mipmap\.ic_launcher_foreground/.test(read(path)), `${path}: посилання на видалений ресурс`);
}

// 4. Manifest
const manifest = read(`${MAIN}/AndroidManifest.xml`);
assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
assert.match(manifest, /android:roundIcon="@mipmap\/ic_launcher_round"/);

console.log('OK: іконка застосунку (адаптивна з монохромним шаром, PNG 48–192 і 512, без залишків іконки Capacitor, manifest)');
