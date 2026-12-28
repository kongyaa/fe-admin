import { blockKey } from '../pipeline/expected-window.js';
import { createPart, objectsOf } from './part.js';

// 경쟁률 점검. 청약홈 값의 '경쟁률 = 접수 / 세대'는 우리 코드가 나눈 값(applyhome-competition.js)이라 다시 나눠 보는 것은 점검이 아니다. 세지 않는다.
// 대신 (1) 기사에서 손으로 옮긴 접수·세대·경쟁률 세 숫자가 서로 맞는지, (2) 같은 블록의 기사 값과 청약홈 값이 맞는지를 본다.

const API = '청약홈';
const near = (a, b) => Math.abs(a - b);
// 기사에 적힌 자릿수의 한 단위. 반올림과 버림을 모두 받아들인다. 짧게 적은 큰 단위(예: 1 대 1)는 2%까지만
const unitOf = (rate) => 10 ** -(String(rate).split('.')[1]?.length ?? 0);
const allowance = (stated, exact) => Math.min(unitOf(stated), Math.max(0.01, exact * 0.02)) + 1e-9;

const SCOPES = ['1순위', '일반공급', '1·2순위'];
const scopeOf = (value) => {
  const text = String(value ?? '').replace(/\s+/g, '').replace(/[ㆍ,/~및]/g, '·');
  return SCOPES.includes(text) ? text : null;
};

/**
 * towns: loadNewtowns 결과(없으면 null). 보도 값은 지도 자료가 아니라 newtowns.yaml에서 읽는다(지도는 청약홈 값이 있으면 보도 값을 싣지 않는다).
 * computed: yaml에 경쟁률이 없어 읽을 때 접수/세대로 채운 항목의 열쇠(`지구 id|블록|공고일`). 이것도 우리가 나눈 값이라 뺀다.
 */
export function checkCompetition(site, towns, computed = new Set()) {
  const maths = createPart('rateMath', '기사 경쟁률의 셈(접수 ÷ 세대)');
  const cross = createPart('ratePress', '기사 경쟁률과 청약홈 경쟁률');
  const published = new Map();
  for (const project of site.projects) {
    for (const row of objectsOf(project.blocks)) {
      const { performance } = row;
      if (row.rental || performance?.competition?.source !== API) continue;
      published.set(`${project.id}|${blockKey(row.block)}`, performance);
      maths.skip('청약홈 값은 우리 코드가 나눈 값이라 다시 나눠도 늘 맞음');
    }
  }
  if (!towns) return [maths.finish({ notes: ['newtowns.yaml이 없어 보도된 경쟁률을 보지 못했습니다.'] }), cross.finish()];
  for (const town of towns.projects) {
    for (const entry of objectsOf(town.history)) {
      const press = entry.competition;
      if (!press) continue;
      const label = `${town.name} ${entry.block}`;
      if (computed.has(`${town.id}|${entry.block}|${entry.noticeDate}`)) maths.skip('기사에 경쟁률이 없어 우리가 나눈 값');
      else if (!(press.households > 0) || !Number.isFinite(press.applicants)) maths.skip('접수나 세대 수를 모름');
      else {
        const exact = press.applicants / press.households;
        maths.check(near(press.rate, exact) <= allowance(press.rate, exact),
          `${label}: 적힌 경쟁률 ${press.rate}, 접수 ${press.applicants} ÷ 세대 ${press.households} = ${exact.toFixed(2)}`);
      }
      const performance = published.get(`${town.id}|${blockKey(entry.block)}`);
      if (!performance) {
        cross.skip('같은 블록의 청약홈 값이 없음');
        continue;
      }
      const api = performance.competition;
      const scope = scopeOf(press.scope);
      if (performance.noticeDate !== entry.noticeDate) cross.skip('공고일이 달라 같은 공고인지 알 수 없음');
      else if (!scope || scope !== scopeOf(api.scope)) cross.skip(`범위가 다름(기사 ${press.scope ?? '모름'}, 청약홈 ${api.scope ?? '모름'})`);
      else {
        cross.check(near(press.rate, api.rate) <= Math.max(allowance(press.rate, api.rate), api.rate * 0.01),
          `${label}: 기사 ${press.rate}, 청약홈 ${api.rate} (${scope})`);
      }
    }
  }
  return [maths.finish(), cross.finish()];
}
