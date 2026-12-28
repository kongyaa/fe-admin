// 배포할 사이트의 스크립트와 스타일 주소에 ?v=<커밋>을 붙인다. 배포 직후 브라우저가 저장해 둔 옛 파일과 새 파일을 섞어 쓰지 않게 한다.
// 사용: node scripts/stamp-site.js --from site --out dist-site --version <커밋>
// 저장소의 파일은 고치지 않고 --out 에 복사본을 만든다. 붙이지 못한 주소가 하나라도 남으면 실패한다(종료 코드 1).

import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const TAG = /<(?:script|link)\b[^>]*>/gi;
const REF = /(\s(?:src|href)=")([^"]*)(")/i;
const isLocalFile = (url) => /\.(?:js|css)(?:[?#]|$)/i.test(url) && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url);
// import … from './x.js', export … from './x.js', import './x.js', import('./x.js')
const IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"?#]+\.js)\2/g;
// 따옴표 안의 .js 주소는 모두 붙인 import 여야 한다. 새 꼴의 import 를 놓치면 여기서 걸린다
const QUOTED_JS = /(['"`])([^'"`\s]*\.js(?:\?[^'"`\s]*)?)\1/g;
const COMMENTS = /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm;

// 따옴표 없는 주소: <script src=app.js>
const BARE_REF = /\s(?:src|href)\s*=\s*([^"'\s>]+)/gi;

/** index.html 의 스크립트·스타일 주소에 붙인다. 반환 { text, files: 가리킨 파일 이름 } */
export function stampHtml(html, version) {
  const files = [];
  const text = html.replace(TAG, (tag) => tag.replace(REF, (all, head, url, tail) => {
    if (!isLocalFile(url)) return all;
    if (/[?#]/.test(url)) throw new Error(`이미 꼬리가 붙은 주소: ${url}`);
    files.push(url.replace(/^\.\//, ''));
    return `${head}${url}?v=${version}${tail}`;
  }));
  return { text, files };
}

/** 모듈의 상대 import 에 붙인다. 반환 { text, files } */
export function stampModule(code, version) {
  const files = [];
  const text = code.replace(IMPORT, (_, head, quote, url) => {
    files.push(url.replace(/^\.\//, ''));
    return `${head}${quote}${url}?v=${version}${quote}`;
  });
  return { text, files };
}

/** 붙이지 못한 주소 목록 */
export function unstamped(name, text, version) {
  const found = name.endsWith('.html')
    ? [...text.matchAll(/["']([^"'\s]+\.(?:js|css)(?:\?[^"'\s]*)?)["']/gi), ...(text.match(TAG) ?? []).flatMap((tag) => [...tag.matchAll(BARE_REF)])].map((m) => m[1]).filter(isLocalFile)
    : [...text.replace(COMMENTS, '').matchAll(QUOTED_JS)].map((m) => m[2]);
  return found.filter((url) => !url.endsWith(`?v=${version}`));
}

/** from 을 out 으로 복사하고 붙인다. 반환 { html, modules, links }(붙인 수) */
export function stampSite({ from, out, version }) {
  if (!/^[0-9a-z]{4,40}$/i.test(version ?? '')) throw new Error('--version 은 영문과 숫자 4~40자여야 합니다');
  const src = resolve(from);
  const dest = resolve(out);
  const inside = relative(src, dest);
  if (!inside || !(inside.startsWith('..') || /^[a-z]:/i.test(inside)) || src.startsWith(dest + sep)) throw new Error('--out 은 --from 의 바깥이어야 합니다');
  if (existsSync(dest)) throw new Error('--out 폴더가 이미 있습니다');
  cpSync(src, dest, { recursive: true });

  const missed = [];
  const check = (name, text, files) => {
    for (const file of files) if (!existsSync(join(dest, file))) missed.push(`${name}: ${file} 파일 없음`);
    for (const url of unstamped(name, text, version)) missed.push(`${name}: ${url}`);
  };
  const page = stampHtml(readFileSync(join(dest, 'index.html'), 'utf8'), version);
  check('index.html', page.text, page.files);
  if (!page.files.some((f) => f.endsWith('.js')) || !page.files.some((f) => f.endsWith('.css'))) missed.push('index.html: 스크립트나 스타일 주소가 없음');
  writeFileSync(join(dest, 'index.html'), page.text);

  // 붙이는 것은 맨 위 폴더의 파일뿐이다. 아래 폴더에 스크립트나 스타일이 생기면 모르고 지나치지 않게 실패한다
  const names = readdirSync(dest, { recursive: true }).map((name) => name.replaceAll(sep, '/'));
  for (const name of names) if (name !== basename(name) && /\.(?:m?js|css|html)$/i.test(name)) missed.push(`${name}: 아래 폴더의 파일은 붙이지 못함`);
  for (const name of names.filter((n) => n === basename(n) && /\.css$/i.test(n))) {
    if (/@import\b/i.test(readFileSync(join(dest, name), 'utf8').replace(COMMENTS, ''))) missed.push(`${name}: @import 는 붙이지 못함`);
  }
  const modules = names.filter((name) => name === basename(name) && name.endsWith('.js'));
  let links = 0;
  for (const name of modules) {
    const { text, files } = stampModule(readFileSync(join(dest, name), 'utf8'), version);
    check(name, text, files);
    links += files.length;
    writeFileSync(join(dest, name), text);
  }
  if (missed.length) throw new Error(`붙이지 못한 주소 ${missed.length}개\n${missed.join('\n')}`);
  return { html: page.files.length, modules: modules.length, links };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1];
  try {
    const n = stampSite({ from: arg('from'), out: arg('out'), version: arg('version') });
    console.log(`stamp html=${n.html} modules=${n.modules} imports=${n.links}`);
  } catch (error) {
    console.error(`stamp failed: ${error.message}`);
    process.exitCode = 1;
  }
}
