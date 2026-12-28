import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { fitsRate } from '../src/accuracy/competition.js';
import { DEFAULT_NEWTOWNS } from '../src/pipeline/build-map.js';

// 기사에서 손으로 옮긴 경쟁률이 함께 옮긴 접수와 세대로 설명되는지. 옮길 때의 오타를 잡는 시험이지 정확도 점검이 아니다.
test('newtowns.yaml: hand-copied press rates fit their own applicants and households', () => {
  const { towns } = parse(readFileSync(DEFAULT_NEWTOWNS, 'utf8'));
  const entries = towns.flatMap((town) => (town.history ?? []).map((entry) => ({ id: town.id, block: entry.block, ...entry.competition })))
    .filter(({ rate, applicants, households }) => rate > 0 && applicants > 0 && households > 0);
  assert.ok(entries.length > 0);
  for (const {
    id, block, rate, applicants, households,
  } of entries) assert.ok(fitsRate(rate, applicants / households), `${id} ${block}: ${rate} / ${applicants / households}`);
});

test('fitsRate: rounding and cutting off both pass, a wrong copy does not', () => {
  assert.deepEqual([fitsRate(3.14, 721 / 229), fitsRate(63, 7290 / 116), fitsRate(55.5, 9871 / 194)], [true, true, false]);
});
