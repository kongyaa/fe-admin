import { audienceOf } from '../pipeline/rentals/classify.js';
import { REASONS, agreesWithCap } from '../pipeline/rentals/jeonse.js';
import { isDay } from './history.js';
import { createPart, listOf, objectsOf, won } from './part.js';

// 임대 메뉴의 점검: 전세 비교가 공식 발표와 어긋나는지, 접수 날짜와 신청 대상을 읽었는지.

const NO_RENTALS = '사이트 자료에 임대 메뉴가 아직 없습니다';
const noticesOf = (site) => (Array.isArray(site.rentals?.notices) ? objectsOf(site.rentals.notices) : null);
const nameOf = (notice) => String(notice.name ?? notice.title ?? '이름 없는 공고');

/**
 * 우리가 계산한 주변 전세 중간값과 기관의 발표('보증금은 주변 전세의 80% 이하').
 * 지도는 발표와 맞는 비교만 싣고 나머지는 jeonseHeld로 옮긴다. 화면에 실린 것(jeonse)만 세면 늘 100%이므로 둘 다 센다.
 */
export function checkDeposits(site) {
  const { part, check, skip, finish } = createPart('deposit', '주변 전세 비교와 공식 발표');
  const notices = noticesOf(site);
  if (!notices) return finish({ missing: NO_RENTALS });
  const compared = new Set();
  for (const notice of notices) {
    const share = Number(notice.depositCap?.share);
    const official = share > 0 && share <= 1;
    for (const complex of objectsOf(notice.complexes)) {
      for (const unit of objectsOf(complex.units)) {
        const ours = unit.jeonse ?? unit.jeonseHeld ?? null;
        const hidden = !ours && unit.jeonseReason === REASONS.official;
        // 비교 대상이 아닌 주택형(월세가 있거나 보증금·면적을 모름)은 비교도 이유도 없다
        if (!ours && !unit.jeonseReason) continue;
        const label = `${nameOf(notice)} ${complex.name ?? ''} ${unit.area}㎡`.replace(/\s+/g, ' ');
        if (!official) skip(ours ? '공식 발표가 없음' : '공식 발표도 우리 비교도 없음');
        else if (hidden) {
          compared.add(notice);
          check(false, `${label}: 발표와 어긋나 싣지 않음(계산한 값은 남아 있지 않음)`);
        } else if (!(ours?.median > 0) || !(unit.deposit > 0)) skip('발표는 있으나 우리 비교값이 없음(거래 부족이나 조회 실패)');
        else {
          compared.add(notice);
          // 판정은 지도가 싣고 숨기는 기준과 같은 함수로 한다
          const least = unit.deposit / share;
          check(agreesWithCap(notice.depositCap, unit.deposit, ours.median), `${label}: 우리 중간값 ${won(ours.median)}, 발표대로면 ${won(least)} 이상`
            + ` (보증금 ${won(unit.deposit)}, ${ours.scopeLabel ?? '범위 모름'} 거래 ${ours.samples ?? '?'}건)`);
        }
      }
    }
  }
  // 지도 빌드도 같은 수를 센다. 다르면 자료의 꼴이 바뀌어 여기서 놓치고 있을 수 있다
  const built = site.rentals.sources?.jeonse?.official;
  if (built?.agree + built?.contradict > 0 && (built.agree !== part.matched || built.contradict !== part.checked - part.matched)) {
    part.notes.push(`지도 빌드가 센 수(맞음 ${built.agree}, 어긋남 ${built.contradict})와 다릅니다. 자료의 꼴이 바뀌었는지 확인하세요.`);
  }
  if (part.checked) {
    part.notes.push(`공고 ${compared.size}건에서 나온 주택형들입니다. 발표는 상한이라, 맞았다는 것은 '어긋나지 않는다'는 뜻일 뿐 중간값이 정확하다는 뜻이 아닙니다.`);
    part.notes.push('어긋난 비교는 화면에 실리지 않습니다. 여기서는 싣기 전 값으로 셉니다.');
  }
  return finish();
}

export function checkDates(site) {
  const { check, finish } = createPart('dates', '임대 공고의 접수 날짜', 'coverage');
  const notices = noticesOf(site);
  if (!notices) return finish({ missing: NO_RENTALS });
  for (const notice of notices) {
    const periods = objectsOf(notice.periods);
    const wrong = periods.some(({ start, end }) => !isDay(start) || !isDay(end) || end < start || (isDay(notice.noticeDate) && start < notice.noticeDate));
    const why = notice.correction ? '정정 글로 기간이 지워짐' : '기간을 읽지 못함';
    check(periods.length > 0 && !wrong, `${nameOf(notice)}: ${periods.length ? '날짜의 앞뒤가 맞지 않음' : why}`);
  }
  return finish();
}

export function checkAudienceKnown(site) {
  const { check, finish } = createPart('audience', '임대 공고의 신청 대상', 'coverage');
  const notices = noticesOf(site);
  if (!notices) return finish({ missing: NO_RENTALS });
  for (const notice of notices) check(listOf(notice.audience).length > 0, `${nameOf(notice)}: 대상을 알 수 없음(${notice.type ?? '유형 모름'})`);
  return finish();
}

// 자격 글에 적힌 대상. classify.js보다 넓게 읽는다
const GROUPS = {
  신혼부부: /신혼|신생아|예비\s*부부|혼인\s*신고/,
  청년: /청년|대학생|취업\s*준비|사회\s*초년생/,
};
const GENERAL = /무주택\s*세대\s*(구성원|주)/;

// 표시와 글의 어긋난 점. 글에서 대상을 읽지 못하면 null
function mismatches(tags, text) {
  const named = Object.keys(GROUPS).filter((tag) => GROUPS[tag].test(text));
  const general = GENERAL.test(text);
  if (!general && named.length === 0) return null;
  const problems = [];
  // 무주택세대구성원이면 누구나 신청하는 공고는 신혼부부를 따로 적지 않아도 맞는 표시다
  if (!general) problems.push(...tags.filter((tag) => !named.includes(tag)).map((tag) => `글에 ${tag} 대상이 없음`));
  if (!tags.includes('일반')) {
    problems.push(...named.filter((tag) => !tags.includes(tag)).map((tag) => `글에 있는 ${tag} 대상이 표시에 없음`));
    if (named.length === 0) problems.push('글은 무주택세대구성원이면 되는데 일반 표시가 없음');
  }
  return problems;
}

// 유형만 보고 대상을 정하는 유형인지(글을 넣어도 결과가 같다)
const ignoresText = (type) => {
  const fixed = audienceOf({ title: '', type });
  return fixed.length > 0 && audienceOf({ title: '', text: '신혼부부', type }).join() === fixed.join();
};

/**
 * 대상 표시와 공고의 자격 글이 어긋나는지. 표시를 그 글에서 읽어 정한 공고는 뺀다(같은 글을 두 번 읽은 것이라 늘 맞는다).
 * 유형이나 제목으로 정한 표시만 글과 견준다.
 */
export function checkAudienceText(site) {
  const { check, skip, finish } = createPart('audienceText', '대상 표시와 공고의 자격 글');
  const notices = noticesOf(site);
  if (!notices) return finish({ missing: NO_RENTALS });
  for (const notice of notices) {
    const tags = listOf(notice.audience);
    const text = typeof notice.audienceText === 'string' ? notice.audienceText : '';
    const fromTitle = audienceOf({ title: notice.title ?? '', type: '' });
    if (!text) skip('자격 글이 없음');
    else if (tags.length === 0) skip('대상 표시가 없음');
    else if (!ignoresText(notice.type) && !tags.every((tag) => fromTitle.includes(tag))) skip('표시를 같은 글에서 읽어 정함(견줘도 늘 맞음)');
    else {
      const problems = mismatches(tags, text);
      if (!problems) skip('자격 글에서 대상을 읽지 못함');
      else check(problems.length === 0, `${nameOf(notice)}: 표시 ${tags.join('·')}, ${problems.join(', ')}`);
    }
  }
  return finish();
}
