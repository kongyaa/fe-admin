import { blockKey } from './expected-window.js';
import { normalizeUrl } from './feed.js';
import { compact } from './link-notices.js';

// 소식 목록에서 같은 이야기를 다룬 기사를 한 묶음으로 잇는다(feed[].storyId). 제목의 낱말만 비교하는 순수 함수다.
// 잘못 묶는 것이 두 번 보이는 것보다 나쁘므로 좁게 잡는다. 묶는 조건(기사끼리만, 공고·단계 소식은 묶지 않는다):
// 1) 주소가 같거나, 문장부호를 뺀 제목이 같다(다른 사업에 붙었어도 같은 기사다).
// 2) 같은 사업이고 날짜 차이가 2일 안이며, 흔한 말과 사업 이름을 뺀 낱말이 둘 이상 같고(그중 하나는 세 글자 이상),
//    그 수가 짧은 제목 낱말의 30% 이상이다. 같은 단위의 숫자나 블록이 서로 다르거나, 한쪽만 반대·취소를 말하면 묶지 않는다.
//    손으로 고른 소식(data/news.yaml)은 제목이 아니라 우리가 적은 요약이라 이 비교를 하지 않는다.
// 묶음에 넣을 때는 묶음 안 기사 절반 이상과 맞아야 한다(하나하나 건너 이어져 다른 이야기가 붙는 것을 막는다).

export const STORY_DAYS = 2;
export const MIN_SHARED = 2;
export const MIN_SHARE = 0.3;
const PREFIX_TAIL = 3; // '연장'과 '연장된다'처럼 앞이 같고 뒤에 세 글자까지 더 붙은 낱말은 같은 말로 본다

const PUNCT = /[\s"'“”‘’`.,·…!?:;~\-–—[\](){}<>『』「」【】|/&]+/g;
// 어느 기사에나 나오는 말. 앞에서부터 맞으면 뺀다('재개발사업', '분양가')
const COMMON = ('재개발 재건축 정비 구역 지구 단지 아파트 주택 사업 조합 추진 선정 속도 분양 청약 공급 착공 이주 입주 준공 계획 확정 승인 통과 인가 관리처분 공고 본격 '
  + '돌입 시작 예정 최고 최대 최초 규모 가구 세대 신도시 공공 민간 일반 서울 경기 인천 수도권 국토부 정부 의원 주민 촉구 마감 순위 특별 경쟁률 단독 종합 포토 부동산 '
  + '현대건설 삼성물산 대우건설 롯데건설 포스코이앤씨 디에이치 래미안 자이 힐스테이트 푸르지오 아크로 더샵 롯데캐슬 르엘 아이파크 편한세상 써밋 오티에르 드파인').split(' ');
const EXACT_COMMON = new Set(['LH', 'SH', 'GH', 'HDC', 'GS건설', 'DL이앤씨', 'SK에코플랜트', '3기', '내년', '올해', '오늘', '이달']);
const PARTICLE = /(?:에서|까지|부터|으로|에게|보다|[은는을를의에로도와과])$/;
const NEGATIVE = /반대|반발|취소|철회|무산|중단|부결|백지화/;
const BLOCK = /(?<![0-9A-Z-])([A-Z]{1,2}-?\d{1,3}(?:-\d+)?)(?=BL|블록|[^0-9A-Z-]|$)/g;
const NUMBER = /(\d[\d,]*(?:\.\d+)?)\s*(가구|세대|호|층|대\s*1|억|㎡|%|순위|차)/g;
const UNIT = { 가구: '세대', 호: '세대' };

const titleKey = (title) => String(title ?? '').toLowerCase().replace(PUNCT, '');

// 제목 → 비교할 낱말. names: 사업·지역·단지 이름(어느 기사에나 나오므로 뺀다)
export function storyWords(title, names = []) {
  const own = names.map(compact).filter((name) => name.length >= 2);
  const words = String(title ?? '')
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/^\s*(?:\[[^\]]*\]\s*)+/, '')
    .replace(/[^\s…]+(?:\.{3}|…)\s*$/, ' ') // 잘린 제목의 마지막 낱말은 온전하지 않다
    .split(PUNCT).map((word) => (word.length > 2 ? word.replace(PARTICLE, '') : word))
    .filter((word) => word.length >= 2 && !EXACT_COMMON.has(word.toUpperCase()));
  return [...new Set(words)].filter((word) => !COMMON.some((common) => word.startsWith(common))
    && !/^\d+$/.test(word)
    && !/^[A-Z]{1,2}\d+(?:블록|BL)?$/i.test(word)
    && !own.some((name) => name.includes(word) || word.includes(name)));
}

const sameWord = (a, b) => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long === short || (long.startsWith(short) && long.length - short.length <= PREFIX_TAIL && !/\d/.test(short));
};

// 단위별 숫자('464가구'와 '464세대'는 같다). 같은 단위인데 겹치는 값이 없으면 다른 이야기다
function numbers(title) {
  const found = new Map();
  for (const [, value, raw] of String(title ?? '').matchAll(NUMBER)) {
    const unit = UNIT[raw] ?? raw.replace(/\s/g, '');
    found.set(unit, (found.get(unit) ?? new Set()).add(value.replace(/,/g, '')));
  }
  const blocks = [...String(title ?? '').toUpperCase().matchAll(BLOCK)].map(([, block]) => blockKey(block));
  if (blocks.length) found.set('블록', new Set(blocks));
  return found;
}

function conflicts(a, b) {
  if (NEGATIVE.test(a.title) !== NEGATIVE.test(b.title)) return true;
  return [...a.numbers].some(([unit, values]) => b.numbers.has(unit) && ![...values].some((value) => b.numbers.get(unit).has(value)));
}

const dayGap = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

export function sameStory(a, b) {
  if ((a.url && a.url === b.url) || (a.key && a.key === b.key)) return true;
  if (!a.article || !b.article || a.projectId !== b.projectId || dayGap(a.date, b.date) > STORY_DAYS || conflicts(a, b)) return false;
  const shared = a.words.filter((word) => b.words.some((other) => sameWord(word, other)));
  return shared.length >= MIN_SHARED && shared.some((word) => word.length >= 3)
    && shared.length / Math.min(a.words.length, b.words.length) >= MIN_SHARE;
}

// 사업을 부르는 이름들: 사업 이름과 그 줄기, 구·시, 이어진 공고의 단지 이름, 보도된 단지 이름
export function projectNames(project) {
  if (!project) return [];
  const base = String(project.name ?? '').replace(/\([^)]*\)/g, '');
  const area = compact(base).replace(/^(서울|인천|부천|하남|구리|고양|남양주|광명)(?=.{2})/, '');
  const phrases = [base, ...(project.notices ?? []).map((notice) => notice.name), project.plan?.brand, project.sold?.name].filter(Boolean);
  return [base, area, project.district, String(project.district ?? '').replace(/[시구]$/, ''),
    ...phrases.flatMap((phrase) => String(phrase).split(PUNCT))].filter((name) => name && name.length >= 2);
}

/**
 * 소식마다 storyId를 붙인다(같은 값 = 같은 이야기). 순서는 바꾸지 않는다.
 * 묶음의 값은 가장 먼저 난 기사의 id다. 뒤에 비슷한 기사가 더 나와도 값이 바뀌지 않는다.
 */
export function withStories(feed, projects) {
  const names = new Map(projects.map((project) => [project.id, projectNames(project)]));
  const groups = [];
  for (const entry of [...feed].reverse()) {
    if (entry.kind !== '뉴스') continue;
    const item = {
      id: entry.id, date: entry.date, projectId: entry.projectId, title: String(entry.title ?? ''),
      url: entry.source?.url ? normalizeUrl(entry.source.url) : null,
      article: entry.source?.provider === 'naver',
      key: titleKey(entry.title), words: storyWords(entry.title, names.get(entry.projectId)), numbers: numbers(entry.title),
    };
    const found = groups.map((group) => ({ group, share: group.filter((other) => sameStory(item, other)).length / group.length }))
      .filter(({ share }) => share >= 0.5).sort((a, b) => b.share - a.share)[0];
    if (found) found.group.push(item);
    else groups.push([item]);
  }
  const story = new Map(groups.flatMap((group) => group.map((item) => [item.id, group[0].id])));
  return feed.map((entry) => ({ ...entry, storyId: story.get(entry.id) ?? entry.id }));
}
