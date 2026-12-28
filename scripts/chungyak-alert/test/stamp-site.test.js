// 배포 복사본에 ?v=<커밋>을 붙이는 스크립트(scripts/stamp-site.js)
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stampHtml, stampModule, stampSite, unstamped } from '../scripts/stamp-site.js';

const SITE = fileURLToPath(new URL('../site', import.meta.url));

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function small(dir, files) {
  const from = join(dir, 'site');
  mkdirSync(from);
  const base = { 'index.html': '<link rel="stylesheet" href="style.css"><script type="module" src="app.js"></script>', 'style.css': '', 'app.js': "import './a.js';\n", 'a.js': 'export const a = 1;\n' };
  for (const [name, text] of Object.entries({ ...base, ...files })) {
    mkdirSync(dirname(join(from, name)), { recursive: true });
    writeFileSync(join(from, name), text);
  }
  return { from, out: join(dir, 'out'), version: 'abc1234' };
}

test('stamp: the real site, every script, style and import, and the source files stay as they are', (t) => {
  const out = join(temp(t), 'out');
  const before = readdirSync(SITE).map((f) => readFileSync(join(SITE, f), 'utf8'));
  const n = stampSite({ from: SITE, out, version: 'abc1234' });
  assert.deepEqual(readdirSync(SITE).map((f) => readFileSync(join(SITE, f), 'utf8')), before);
  assert.deepEqual(readdirSync(out).sort(), readdirSync(SITE).sort());
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.ok(html.includes('src="app.js?v=abc1234"') && html.includes('href="style.css?v=abc1234"') && html.includes('src="theme-init.js?v=abc1234"'));
  assert.ok(html.includes('https://fonts.googleapis.com/css2?family=IBM')); // 다른 곳의 주소는 그대로
  assert.ok(n.html > 3 && n.links > 20);
  // 미리 받는 주소와 import 주소가 같아야 같은 모듈을 두 번 받지 않는다
  const preload = new Set([...html.matchAll(/modulepreload" href="([^"]+)"/g)].map((m) => m[1]));
  for (const f of readdirSync(out).filter((x) => x.endsWith('.js'))) {
    for (const [, url] of readFileSync(join(out, f), 'utf8').matchAll(/from '\.\/([^']+)'/g)) assert.ok(preload.has(url), `${f}: ${url}`);
  }
});

test('stamp: every import form', () => {
  const code = "import a, { b } from './a.js';\nexport * from './b.js';\nimport './c.js';\nconst d = await import('./d.js');\nimport {\n  e,\n} from \"./e.js\";\nimport f from 'node:fs';\n";
  const { text, files } = stampModule(code, 'v123');
  assert.deepEqual(files, ['a.js', 'b.js', 'c.js', 'd.js', 'e.js']);
  assert.deepEqual(unstamped('x.js', text, 'v123'), []);
  assert.deepEqual(stampHtml('<a href="x.js">', 'v123').files, []);
});

test('stamp: a missed address, a missing file or a bad target fails', (t) => {
  const run = (files, over = {}) => {
    const dir = temp(t);
    return () => stampSite({ ...small(dir, files), ...over });
  };
  assert.doesNotThrow(run({}));
  assert.throws(run({ 'app.js': "const name = './a.js';\nawait import(name);\n" }), /붙이지 못한 주소 1개[\s\S]*app\.js: \.\/a\.js/);
  assert.throws(run({ 'app.js': 'await import(`./a.js`);\n' }), /a\.js/);
  assert.throws(run({ 'app.js': "import './none.js';\n" }), /none\.js 파일 없음/);
  assert.throws(run({ 'index.html': "<link rel='stylesheet' href='style.css'><script src=\"app.js\"></script>" }), /style\.css/);
  assert.throws(run({ 'index.html': '<p>x</p>' }), /주소가 없음/);
  // 따옴표 없는 주소, 아래 폴더의 파일, CSS @import
  const page = '<link rel="stylesheet" href="style.css"><script src="app.js"></script>';
  assert.throws(run({ 'index.html': `${page}<script type=module src=a.js></script>` }), /index\.html: a\.js/);
  assert.throws(run({ 'index.html': `${page}<link rel=stylesheet href=style.css>` }), /index\.html: style\.css/);
  assert.doesNotThrow(run({ 'index.html': `${page}<script src=https://example.com/a.js></script>` }));
  assert.throws(run({ 'parts/deep/b.js': '' }), /parts\/deep\/b\.js: 아래 폴더/);
  assert.throws(run({ 'parts/b.css': '' }), /parts\/b\.css: 아래 폴더/);
  assert.doesNotThrow(run({ 'img/a.svg': '<svg/>' }));
  assert.throws(run({ 'style.css': '@import url("base.css");\n' }), /style\.css: @import/);
  assert.throws(run({ 'style.css': "@import 'base.css';\n" }), /style\.css: @import/);
  assert.doesNotThrow(run({ 'style.css': '/* @import 는 쓰지 않는다 */\nb { color: red }\n' }));
  assert.throws(run({}, { version: '' }), /--version/);
  assert.throws(run({}, { version: undefined }), /--version/);
  const inside = small(temp(t), {});
  assert.throws(() => stampSite({ ...inside, out: join(inside.from, 'out') }), /바깥/);
  assert.throws(() => stampSite({ ...inside, out: inside.from }), /바깥/);
});

test('workflow: stamps after the build and uploads the stamped copy', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/chungyak-map.yml', import.meta.url), 'utf8');
  const at = ['src/pipeline/build-map.js --out site/projects.json', 'scripts/stamp-site.js --from site --out dist-site --version "${GITHUB_SHA::7}"', 'path: scripts/chungyak-alert/dist-site'].map((s) => yml.indexOf(s));
  assert.ok(at.every((i) => i > 0) && at[0] < at[1] && at[1] < at[2], at.join());
});
