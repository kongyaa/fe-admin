import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_RENTALS } from '../src/pipeline/build-map.js';
import { applyDetail, loadRentals, parseRentals } from '../src/pipeline/rentals/rentals-yaml.js';

const notice = (body) => `asOf: "2026-12-29"\nnotices:\n  - seq: "1"\n${body}`;
const SOURCE = '    sources: [{ title: 기사, url: "https://example.com/a", date: "2026-12-21" }]\n';
const units = (value) => notice(`    complexes: [{ name: 가, district: 강서구, dong: 마곡동, units: ${value} }]\n${SOURCE}`);

test('저장소의 rentals.yaml: 승인된 화면의 두 공고', () => {
  const { asOf, notices } = loadRentals(DEFAULT_RENTALS);
  assert.equal(asOf, '2026-12-29');
  assert.deepEqual(notices.map((n) => [n.seq, n.complexes.length, n.sources.length]), [['315160', 6, 3], ['315155', 5, 2]]);
  // 신규 단지의 물량 합계가 공고의 신규 물량과 맞는다
  assert.deepEqual(notices.map((n) => n.complexes.reduce((sum, c) => sum + c.households, 0)), [387, 149]);
  assert.deepEqual(notices[0].complexes.flatMap((c) => c.units.map((u) => u.deposit)), [42666, 48360, 61932, 49686, 64662, 74022, 62258, 73320, 41808, 68094, 60450]);
  // 출처를 읽고 확인한 공고에만 공식 발표를 적는다
  assert.deepEqual(notices.map((n) => [n.depositCap?.share ?? null, n.depositCap?.source.url ?? null]), [[0.8, 'https://mediahub.seoul.go.kr/archives/2020433'], [null, null]]);
  assert.ok(notices[1].complexes.every((c) => c.district && c.units.every((u) => u.deposit === null)));
  assert.deepEqual(notices[0].complexes[0], {
    name: '마곡엠밸리 16단지', district: '강서구', dong: '마곡동', households: 240, units: [{ area: 51, deposit: 42666 }, { area: 59, deposit: 48360 }, { area: 84, deposit: 61932 }], sources: [],
  });
});

test('형식 오류는 종류별로 멈춘다', () => {
  const kind = (source, expected) => assert.throws(() => parseRentals(source), { kind: expected }, source);
  kind('a: [', 'rentals_yaml');
  kind('- 1', 'rentals_shape');
  kind('', 'rentals_shape');
  kind('notices: x', 'rentals_shape');
  kind('notices: [1]', 'rentals_shape');
  kind('notice: []', 'rentals_field');
  kind(notice('    sumary: 오타\n').concat(SOURCE), 'rentals_field');
  kind(`notices:\n  - seq: abc\n${SOURCE}`, 'rentals_field');
  kind(`notices:\n  - seq: "1"\n${SOURCE}  - seq: "1"\n${SOURCE}`, 'rentals_field');
  kind(units('[{ area: 59 }]'), 'rentals_field');
  kind(units('[{ area: 0, deposit: null }]'), 'rentals_field');
  kind(units('[{ area: 59, deposit: "4억" }]'), 'rentals_field');
  kind(notice(`    complexes: [{ name: 가, dong: 마곡동 }]\n${SOURCE}`), 'rentals_field');
  kind(notice(`    complexes: [{ name: 가, district: 강서 }]\n${SOURCE}`), 'rentals_field');
  kind(notice(`    complexes: [{ name: 가 }, { name: 가 }]\n${SOURCE}`), 'rentals_field');
  kind(notice(`    facts: [{ label: 보증금 }]\n${SOURCE}`), 'rentals_field');
  kind(notice('    sources: [{ title: 기사, url: "https://example.com", date: "2026-13-01" }]\n'), 'rentals_field');
  kind(notice('    summary: 출처 없음\n'), 'rentals_source');
  kind(notice('    sources: [{ title: 기사, url: "javascript:alert(1)" }]\n'), 'rentals_source');
  const cap = (value) => notice(`    depositCap: ${value}\n${SOURCE}`);
  const FROM = 'source: { title: 서울시, url: "https://example.com/c", date: "2026-12-21" }';
  assert.deepEqual(parseRentals(cap(`{ share: 0.8, by: 서울시, ${FROM} }`)).notices[0].depositCap, { share: 0.8, by: '서울시', source: { title: '서울시', url: 'https://example.com/c', date: '2026-12-21' } });
  for (const bad of [`{ share: 80, by: 서울시, ${FROM} }`, `{ share: "80%", by: 서울시, ${FROM} }`, `{ share: 0, by: 서울시, ${FROM} }`, `{ by: 서울시, ${FROM} }`, `{ share: 0.8, ${FROM} }`, `{ share: 0.8, by: 서울시, upto: 1, ${FROM} }`]) kind(cap(bad), 'rentals_field');
  for (const bad of ['{ share: 0.8, by: 서울시 }', '{ share: 0.8, by: 서울시, source: { title: 서울시 } }', '{ share: 0.8, by: 서울시, source: { url: "https://example.com" } }']) kind(cap(bad), 'rentals_source');
  kind(cap('0.8'), 'rentals_shape');
  assert.equal(loadRentals('x', { exists: () => false }), null);
});

test('상세 붙이기: RSS 일정은 그대로, 출처는 한 번씩', () => {
  const detail = parseRentals(notice(`    summary: 요약\n    facts: [{ label: 보증금, value: 80% 이하 }]\n    complexes: [{ name: 가, units: [{ area: 59, deposit: null }], sources: [{ title: 기사, url: "https://example.com/a" }, { title: 둘, url: "https://example.com/b" }] }]\n${SOURCE}`)).notices[0];
  const base = {
    id: 'sh-1', households: 10, audienceText: 'RSS 글', facts: [{ label: '서류심사 대상 발표', value: '2027-02-01' }], complexes: [], sources: [], summary: null, conditions: null,
  };
  const out = applyDetail(base, detail);
  assert.deepEqual([out.households, out.audienceText, out.summary, out.facts.map((f) => f.label)], [10, 'RSS 글', '요약', ['보증금', '서류심사 대상 발표']]);
  assert.deepEqual(out.sources.map((s) => s.url), ['https://example.com/a', 'https://example.com/b']);
  assert.deepEqual(out.complexes, [{
    name: '가', district: null, dong: null, households: null, units: [{
      area: 59, deposit: null, rent: null, jeonse: null, jeonseReason: null,
    }], station: null,
  }]);
  assert.equal('depositCap' in out, false);
  const cap = { share: 0.8, by: '서울시', source: { title: '서울시', url: 'https://example.com/c', date: null } };
  assert.deepEqual(applyDetail(base, { ...detail, depositCap: cap }).depositCap, cap);
  assert.equal(applyDetail(base, undefined), base);
});
