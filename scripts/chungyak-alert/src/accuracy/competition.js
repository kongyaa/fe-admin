import { blockKey } from '../pipeline/expected-window.js';
import { createPart, objectsOf } from './part.js';

// 기사 경쟁률과 청약홈 경쟁률. 청약홈 값의 '경쟁률 = 접수 / 세대'는 우리 코드가 나눈 값(applyhome-competition.js)이라 다시 나눠 보지 않는다.
// 기사에서 옮긴 숫자끼리 맞는지는 매주 바뀌는 것이 아니라 시험(test/map-press-rates.test.js)에서 본다.

const API = '청약홈';
// 기사에 적힌 자릿수의 한 단위. 반올림과 버림을 모두 받아들인다. 짧게 적은 큰 단위(예: 1 대 1)는 2%까지만
const unitOf = (rate) => 10 ** -(String(rate).split('.')[1]?.length ?? 0);
export const fitsRate = (stated, exact) => Math.abs(stated - exact) <= Math.min(unitOf(stated), Math.max(0.01, exact * 0.02)) + 1e-9;

const SCOPES = ['1순위', '일반공급', '1·2순위'];
const scopeOf = (value) => {
  const text = String(value ?? '').replace(/\s+/g, '').replace(/[ㆍ,/~및]/g, '·');
  return SCOPES.includes(text) ? text : null;
};

/**
 * towns: loadNewtowns 결과(없으면 null). 보도 값은 지도 자료가 아니라 newtowns.yaml에서 읽는다(지도는 청약홈 값이 있으면 보도 값을 싣지 않는다).
 */
export function checkCompetition(site, towns) {
  const { check, skip, finish } = createPart('ratePress', '기사 경쟁률과 청약홈 경쟁률');
  if (!towns) return finish({ missing: 'newtowns.yaml이 없어 보도된 경쟁률을 보지 못했습니다' });
  const published = new Map();
  for (const project of site.projects) {
    for (const row of objectsOf(project.blocks)) {
      if (!row.rental && row.performance?.competition?.source === API) published.set(`${project.id}|${blockKey(row.block)}`, row.performance);
    }
  }
  for (const town of towns.projects) {
    for (const entry of objectsOf(town.history)) {
      const press = entry.competition;
      if (!press) continue;
      const performance = published.get(`${town.id}|${blockKey(entry.block)}`);
      const api = performance?.competition;
      const scope = scopeOf(press.scope);
      if (!api) skip('같은 블록의 청약홈 값이 없음');
      else if (performance.noticeDate !== entry.noticeDate) skip('공고일이 달라 같은 공고인지 알 수 없음');
      else if (!scope || scope !== scopeOf(api.scope)) skip(`범위가 다름(기사 ${press.scope ?? '모름'}, 청약홈 ${api.scope ?? '모름'})`);
      else {
        check(fitsRate(press.rate, api.rate) || Math.abs(press.rate - api.rate) <= api.rate * 0.01,
          `${town.name} ${entry.block}: 기사 ${press.rate}, 청약홈 ${api.rate} (${scope})`);
      }
    }
  }
  return finish();
}
