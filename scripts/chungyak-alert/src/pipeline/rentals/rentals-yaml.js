import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { AppError, normalizeDate, safeHttpUrl } from '../../util.js';

// data/rentals.yaml(직접 관리하는 큰 SH 공고의 단지·면적·보증금)을 읽고 검사한다.
// 오류 종류: rentals_yaml(YAML 아님), rentals_shape(목록·객체 꼴), rentals_field(값·모르는 키·중복), rentals_source(출처 없음).

const isEmpty = (value) => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
const fail = (kind) => {
  throw new AppError(`rentals_${kind}`);
};

// 객체인지 보고, 모르는 키가 있으면 멈춘다(오타로 값이 조용히 빠지지 않게)
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('shape');
  if (Object.keys(value).some((key) => !keys.includes(key))) fail('field');
  return value;
}

function list(value) {
  if (isEmpty(value)) return [];
  if (!Array.isArray(value)) fail('shape');
  return value;
}

function text(value) {
  if (isEmpty(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') fail('field');
  return String(value).trim();
}

const required = (value) => text(value) ?? fail('field');

function positive(value, { integer = false } = {}) {
  if (isEmpty(value)) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) fail('field');
  return value;
}

function day(value) {
  if (isEmpty(value)) return null;
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || !normalizeDate(raw)) fail('field');
  return raw;
}

function sourceEntry(raw) {
  const entry = object(raw, ['title', 'url', 'date']);
  const url = safeHttpUrl(entry.url);
  if (!url || isEmpty(entry.title)) fail('source');
  return { title: text(entry.title), url, date: day(entry.date) };
}

function unitEntry(raw) {
  const entry = object(raw, ['area', 'deposit']);
  // 면적은 꼭 적는다. 보증금은 모르면 null로 적는다(키를 빠뜨리면 오류).
  if (!('deposit' in entry)) fail('field');
  return { area: positive(entry.area) ?? fail('field'), deposit: positive(entry.deposit) };
}

function complexEntry(raw) {
  const entry = object(raw, ['name', 'district', 'dong', 'households', 'units', 'sources']);
  const district = text(entry.district);
  const dong = text(entry.dong);
  if (district && !/^[가-힣]+[시군구]$/.test(district)) fail('field');
  if (dong && (!district || !/^[가-힣0-9]+(동|가|읍|면|리)$/.test(dong))) fail('field');
  return {
    name: required(entry.name),
    district,
    dong,
    households: positive(entry.households, { integer: true }),
    units: list(entry.units).map(unitEntry).sort((a, b) => a.area - b.area),
    sources: list(entry.sources).map(sourceEntry),
  };
}

function factEntry(raw) {
  const entry = object(raw, ['label', 'value']);
  return { label: required(entry.label), value: required(entry.value) };
}

// 기관이 발표한 보증금 상한: 주변 전세의 share(0~1) 이하. 발표한 곳(by)과 출처가 있어야 한다
function capEntry(raw) {
  if (isEmpty(raw)) return null;
  const entry = object(raw, ['share', 'by', 'source']);
  const share = positive(entry.share) ?? fail('field');
  if (share > 1) fail('field');
  if (isEmpty(entry.source)) fail('source');
  return { share, by: required(entry.by), source: sourceEntry(entry.source) };
}

function noticeEntry(raw) {
  const entry = object(raw, ['seq', 'summary', 'audienceText', 'facts', 'conditions', 'depositCap', 'complexes', 'sources']);
  const seq = required(entry.seq);
  if (!/^\d{1,12}$/.test(seq)) fail('field');
  const complexes = list(entry.complexes).map(complexEntry);
  if (new Set(complexes.map((complex) => complex.name)).size !== complexes.length) fail('field');
  const sources = list(entry.sources).map(sourceEntry);
  if (sources.length === 0) fail('source');
  return {
    seq,
    summary: text(entry.summary),
    audienceText: text(entry.audienceText),
    facts: list(entry.facts).map(factEntry),
    conditions: text(entry.conditions),
    depositCap: capEntry(entry.depositCap),
    complexes,
    sources,
  };
}

export function parseRentals(source) {
  let doc;
  try {
    doc = parse(String(source ?? ''));
  } catch {
    fail('yaml');
  }
  object(doc, ['asOf', 'notices']);
  const notices = list(doc.notices).map(noticeEntry);
  if (new Set(notices.map((notice) => notice.seq)).size !== notices.length) fail('field');
  return { asOf: day(doc.asOf), notices };
}

// 파일이 없으면 null. 형식 오류는 AppError로 멈춘다.
export function loadRentals(path, { exists = existsSync, read = (p) => readFileSync(p, 'utf8') } = {}) {
  return exists(path) ? parseRentals(read(path)) : null;
}

// SH 공고에 상세를 붙인다. RSS에서 읽은 일정·세대수는 그대로 두고, 상세의 출처는 단지별 출처까지 한 번씩만 싣는다.
export function applyDetail(notice, detail) {
  if (!detail) return notice;
  const sources = [...detail.sources, ...detail.complexes.flatMap((complex) => complex.sources)];
  return {
    ...notice,
    summary: detail.summary,
    audienceText: detail.audienceText ?? notice.audienceText,
    facts: [...detail.facts, ...notice.facts],
    conditions: detail.conditions,
    ...(detail.depositCap ? { depositCap: detail.depositCap } : {}),
    complexes: detail.complexes.map((complex) => ({
      name: complex.name,
      district: complex.district,
      dong: complex.dong,
      households: complex.households,
      units: complex.units.map((unit) => ({
        area: unit.area, deposit: unit.deposit, rent: null, jeonse: null, jeonseReason: null,
      })),
      station: null,
    })),
    sources: sources.filter((source, i) => sources.findIndex((other) => other.url === source.url) === i),
  };
}
