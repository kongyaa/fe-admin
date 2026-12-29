import { isDeepStrictEqual } from 'node:util';

// 거래 행(src/sources/molit.js의 해석 결과) ↔ chungyak.trades 열. 왕복한 행은 원래 행과 필드·타입·null·필드 순서까지 같다.
// 필드를 더하거나 뜻을 바꾸면 여기 열과 schema.sql을 맞추고 parserVersion을 올린다(옛 버전으로 저장한 달은 다시 받는다).

const BASE = [
  ['aptName', 'apt_name'],
  ['umd', 'umd'],
  ['buildYear', 'build_year'],
  ['amount', 'amount'],
  ['area', 'area'],
  ['floor', 'floor'],
  ['dealingGbn', 'dealing_gbn'],
  ['dealDate', 'deal_date'],
  ['jibun', 'jibun'],
  ['aptSeq', 'apt_seq'],
  ['landLease', 'land_lease'],
];
const pick = (fields, values) => Object.fromEntries(fields.map(([name], i) => [name, values[i]]));

export const KINDS = {
  sale: {
    parserVersion: 1,
    fields: BASE,
    decode: (values) => pick(BASE, values),
  },
  presale: {
    parserVersion: 1,
    fields: [...BASE, ['ownership', 'ownership'], ['ipju', 'ipju']],
    // presale은 kind로 알 수 있어 저장하지 않는다. ipju는 입주권 행에만 있는 필드라 없으면 만들지 않는다.
    decode: (values) => {
      const [ownership, ipju] = values.slice(BASE.length);
      return { ...pick(BASE, values), presale: true, ownership, ...(ipju ? { ipju: true } : {}) };
    },
  },
};

// 저장용 JSON(열 이름 → 값, 순서는 seq). 되살린 행이 원래와 다르면(새 필드, -0, 저장할 수 없는 문자) null을 주고 저장하지 않는다.
export function encodeRows(kind, rows) {
  const { fields, decode } = KINDS[kind];
  const json = JSON.stringify(rows.map((row, seq) => ({
    seq, ...Object.fromEntries(fields.map(([name, column]) => [column, row[name] ?? null])),
  })));
  if (json.includes('\\u0000')) return null;
  const back = JSON.parse(json).map((item) => decode(fields.map(([, column]) => item[column])));
  return isDeepStrictEqual(back, rows) ? json : null;
}

// 읽기: 한 달의 행을 [[값, ...], ...] JSON 글로 받는다. 드라이버마다 다른 숫자·날짜 해석을 거치지 않는다.
export const selectColumns = (kind) => KINDS[kind].fields.map(([, column]) => `t.${column}`).join(', ');
export const decodeRows = (kind, json) => JSON.parse(json).map(KINDS[kind].decode);
