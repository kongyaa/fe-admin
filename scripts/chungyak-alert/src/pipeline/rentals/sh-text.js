// SH 게시글 본문(HTML)을 줄 목록으로. 표는 칸을 머리글과 짝지어 '1순위 접수기간: …' 꼴의 줄로 편다.

const NAMED = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  rarr: '→', ndash: '–', mdash: '—', hellip: '…', bull: '•', sim: '~', tilde: '~', minus: '−',
};

export function decodeEntities(value) {
  return String(value ?? '').replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (whole, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

export const squash = (value) => String(value ?? '').replace(/\s+/g, '');

// 편집기가 낱말마다 넣은 빈칸을 줄인다: '2027. 1. 14.( 목 )' → '2027. 1. 14.(목)', '1 순위' → '1순위', '486 호' → '486호'
function tidy(value) {
  return value
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/([([])\s+/g, '$1')
    .replace(/\s+([)\],.:])/g, '$1')
    .replace(/(\d)\s+(?=호|세대|순위|시|분|년|월|일|㎡)/g, '$1')
    .trim();
}

export const CELL = '│';
const TABLE_END = '\u241e';
const MAX_CELL = 200;
const MAX_ROW_LABEL = 24;

const cellText = (html) => html.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, ' ').replace(/<[^<>]+>/g, '').replace(/\s+/g, ' ').trim();
const spanOf = (attributes, name) => Math.min(Math.max(Number(new RegExp(`${name}\\s*=\\s*["']?(\\d{1,2})`, 'i').exec(attributes)?.[1] ?? 1), 1), 20);

// 표 하나 → 칸을 '│'로 이은 줄들. 합친 칸(colspan·rowspan)은 걸친 칸마다 되풀이한다. 긴 글이 든 표(배치용)는 null.
function tableLines(html) {
  const grid = [];
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<\/tr>|<tr\b|$)/gi)].map((match) => match[1]);
  for (const [r, row] of rows.entries()) {
    grid[r] ??= [];
    let column = 0;
    for (const [, attributes, inner] of row.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<\/t[dh]>|<t[dh]\b|$)/gi)) {
      const text = cellText(inner);
      if (text.length >= MAX_CELL) return null;
      while (grid[r][column] !== undefined) column += 1;
      for (let down = 0; down < spanOf(attributes, 'rowspan') && r + down < rows.length; down += 1) {
        grid[r + down] ??= [];
        for (let right = 0; right < spanOf(attributes, 'colspan'); right += 1) grid[r + down][column + right] = text;
      }
    }
  }
  return grid.map((cells) => Array.from(cells, (cell) => cell ?? '').join(` ${CELL} `)).join('\n');
}

const HAS_DATE = /(?:20)?\d{2}\s*[.년/-]\s*\d{1,2}\s*[.월/-]\s*\d{1,2}|\d{1,2}\s*[.월/]\s*\d{1,2}/;
const SCHEDULE_WORD = /접수|신청|청약|순위|인터넷|방문|발표|서류|계약|입주|일정|기간|일시|일자|날짜|시작|마감|제출/;
const unique = (values) => values.filter((value, i) => value && values.indexOf(value) === i);

/**
 * '│'로 나뉜 줄(HTML 표, 글자로 그린 표)에서 날짜 칸에 머리글을 붙인다. 접수기간 칸과 발표 칸이 한 줄로 이어지지 않게 한다.
 * 머리글은 날짜가 나오기 전의 줄들이고, 일정을 뜻하는 말이 있을 때만 쓴다. 짝짓지 못하면 줄을 그대로 둔다.
 */
export function mapTables(lines) {
  const out = [];
  let heads = [];
  let dated = false;
  const flush = () => {
    out.push(...heads.map((cells) => unique(cells).join(` ${CELL} `)));
    heads = [];
    dated = false;
  };
  for (const line of lines) {
    if (!line.includes(CELL) || line === TABLE_END) {
      if (dated) heads = [];
      flush();
      if (line !== TABLE_END) out.push(line);
      continue;
    }
    const cells = line.split(CELL).map((cell) => cell.trim());
    if (!cells.some((cell) => HAS_DATE.test(cell))) {
      if (dated) out.push(unique(cells).join(` ${CELL} `));
      else heads.push(cells);
      continue;
    }
    const rows = heads.filter((row) => row.length === cells.length);
    const header = cells.map((_, i) => unique(rows.map((row) => row[i])).join(' '));
    const label = HAS_DATE.test(cells[0]) ? '' : unique(cells.slice(0, header[1] && header[1] === header[0] && !HAS_DATE.test(cells[1]) ? 2 : 1)).join(' ').slice(0, MAX_ROW_LABEL);
    const at = cells.flatMap((cell, i) => (HAS_DATE.test(cell) ? [i] : []));
    const useful = at.some((i) => SCHEDULE_WORD.test(header[i])) || (SCHEDULE_WORD.test(label) && at.every((i) => header[i]) && at.length > 1);
    if (useful) {
      dated = true;
      for (const i of at) out.push(`${unique([label, header[i]]).join(' ')}: ${cells[i]}`);
    } else {
      if (!dated) flush();
      out.push(unique(cells).join(` ${CELL} `));
    }
  }
  if (dated) heads = [];
  flush();
  return out;
}

// 본문 한 편의 길이 한도(실제 글은 10만 자 안쪽). 넘으면 읽지 않는다: 잘라서 읽으면 접수 줄 일부만 보일 수 있다
const MAX_HTML = 300000;

// 본문 HTML → 줄 목록. 배치용 표의 짧은 칸은 '│'로 이어 한 줄로 둔다.
export function htmlLines(html) {
  const text = String(html ?? '');
  if (text.length > MAX_HTML) return [];
  // 닫는 태그가 없으면 건너뛴다(긴 글에서 끝을 거듭 찾지 않게)
  const plain = (/<\/(?:style|script)>/i.test(text) ? text.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ') : text)
    .replace(/<table\b(?:(?!<table\b)[\s\S])*?<\/table>/gi, (table) => {
      const text = tableLines(table);
      return text === null ? table : `\n${text}\n${TABLE_END}\n`;
    });
  return mapTables(decodeEntities(plain
    .replace(/<t([dh])\b[^>]*>([\s\S]*?)<\/t\1>/gi, (cell, _tag, inner) => (
      inner.includes(TABLE_END) || inner.replace(/<[^<>]+>/g, '').trim().length >= MAX_CELL ? cell : `${cellText(inner)} ${CELL} `
    ))
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^<>]+>/g, ''))
    .replace(/[|┃∣｜]/g, CELL)
    .split('\n').map((line) => tidy(line).replace(/^(?:│\s*)+$/, '').replace(/(?:\s*│)+$/, '')).filter(Boolean));
}
