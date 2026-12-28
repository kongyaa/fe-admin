import {
  AppError, decodeServiceKey, safeError,
} from '../../util.js';
import { FOLDED, MAIN, applySize } from './classify.js';
import { attachJeonse, keepJeonse } from './jeonse.js';
import { carryMyhome, collectMyhome } from './myhome.js';
import { applyDetail } from './rentals-yaml.js';
import {
  decodeFeed, fetchShFeed, keepPrevious, mergeShNotices, parseFeed,
} from './sh-rss.js';

// 임대 메뉴 자료(projects.json의 rentals). SH RSS + 마이홈(LH) 공고, 손으로 정리한 상세(data/rentals.yaml), 주변 전세 비교,
// 하남 지구의 임대 블록. 어떤 자료가 실패해도 지도 빌드는 계속한다(rentals.yaml 형식 오류만 build-map에서 먼저 멈춘다).

const HANAM = '하남시';

// 하남 지구의 임대 블록(블록별 현황의 rental 줄). 새로 모으는 자료는 없다.
export function hanamBlocks(projects) {
  return (projects ?? []).filter((project) => project.district === HANAM).flatMap((project) => (project.blocks ?? [])
    .filter((block) => block.rental === true)
    .map((block) => ({
      town: project.name,
      block: block.block,
      type: block.type ?? null,
      households: block.households ?? null,
      status: block.status,
      statusDate: block.statusDate ?? null,
      plan: block.plan ?? null,
      sources: block.sources ?? [],
    })));
}

// 정렬: 먼저 보여 줄 공고, 접수 시작이 빠른 순, 기간을 모르는 공고는 뒤
function compareNotices(a, b) {
  return Number(a.tier !== MAIN) - Number(b.tier !== MAIN)
    || String(a.start ?? '9999').localeCompare(String(b.start ?? '9999'))
    || String(a.end ?? '9999').localeCompare(String(b.end ?? '9999'))
    || a.id.localeCompare(b.id);
}

async function readSh(sh, { fetch, readFile, sleep }) {
  if (!sh) return { items: null, skipped: 'no_sh' };
  try {
    const xml = sh.file ? decodeFeed(readFile(sh.file)) : await fetchShFeed({ fetch, sleep, ...(sh.url ? { url: sh.url } : {}) });
    return { items: parseFeed(xml), skipped: null };
  } catch (error) {
    const kind = safeError(error);
    return { items: null, skipped: kind === 'unexpected_error' ? 'sh_failed' : kind };
  }
}

// 만들다가 실패했을 때: 이전 배포의 열린 공고는 그대로 이어 싣는다
function failedRentals({ today, projects, previous, kind }) {
  const attempt = (make, fallback = []) => {
    try {
      return make();
    } catch {
      return fallback;
    }
  };
  const { notices, carried } = attempt(() => keepJeonse(keepPrevious({ previous, today }), today), { notices: [], carried: 0 });
  const lh = notices.filter((notice) => notice.id.startsWith('myhome-')).length;
  return {
    asOf: today,
    sources: {
      sh: { count: 0, carried: notices.length - lh, skipped: kind },
      myhome: {
        checked: 0, count: 0, carried: lh, skipped: kind, failed: ['서울', '하남'],
      },
      jeonse: {
        complexes: 0, compared: 0, carried, official: { agree: 0, contradict: 0 }, calls: 0, seconds: 0, skipped: kind, errors: [],
      },
      excluded: 0,
    },
    notices,
    hanamBlocks: attempt(() => hanamBlocks(projects)),
  };
}

/**
 * sh: { url? } | { file } | null(읽지 않음). api가 false면 마이홈·전월세 API를 부르지 않는다.
 * details: loadRentals 결과(없으면 null). previous: 이전 배포의 rentals(없거나 꼴이 달라도 된다). projects: 블록별 현황이 붙은 사업.
 * 반환 { rentals, tagNames }. tagNames는 전월세 응답의 태그 이름(로그용, 출력에 싣지 않는다).
 */
export async function collectRentals({
  fetch, env, today, sleep, now, readFile, sh = null, api = true, details = null, previous = null, projects = [], jeonseBudgetMs,
}) {
  try {
    const key = api ? decodeServiceKey(env.DATA_GO_KR_KEY) || null : null;
    const feed = await readSh(sh, { fetch, readFile, sleep });
    const merged = mergeShNotices({
      items: feed.items, previous: previous?.notices, previousAsOf: previous?.asOf, today,
    });
    const myhome = await collectMyhome({
      fetch, key, today, sleep, ...(now ? { now } : {}),
    });
    // 마이홈이 실패하면 확인하지 못한 지역의 공고는 이전 배포 것을 이어 싣는다
    const carriedLh = carryMyhome({
      previous, today, failed: myhome.failed, seen: myhome.seen,
    });
    const bySeq = new Map((details?.notices ?? []).map((detail) => [`sh-${detail.seq}`, detail]));
    const sized = [...merged.notices, ...myhome.notices, ...carriedLh].map((notice) => {
      const detailed = applyDetail(notice, bySeq.get(notice.id) ?? bySeq.get(notice.replaces));
      return { ...detailed, ...applySize(detailed) };
    }).sort(compareNotices);
    const jeonse = await attachJeonse(sized, {
      fetch, key, today, sleep, now, budgetMs: jeonseBudgetMs, previous: previous?.notices,
    });
    return {
      rentals: {
        asOf: today,
        sources: {
          sh: { count: merged.count, carried: merged.carried, skipped: feed.skipped },
          myhome: {
            checked: myhome.checked, count: myhome.notices.length, carried: carriedLh.length, skipped: myhome.skipped, failed: myhome.failed,
          },
          jeonse: jeonse.stats,
          excluded: merged.excluded + myhome.excluded,
        },
        notices: jeonse.notices,
        hanamBlocks: hanamBlocks(projects),
      },
      tagNames: jeonse.tagNames,
    };
  } catch (error) {
    const kind = error instanceof AppError ? error.kind : 'rentals_failed';
    return {
      rentals: failedRentals({
        today, projects, previous, kind,
      }),
      tagNames: null,
    };
  }
}

/**
 * 이전 배포(projects.json)의 rentals를 함께 읽기 위한 감싸개. previous.js는 projects·feed만 돌려주므로, 같은 응답 글을 여기서 한 번 더 읽는다
 * (다시 받지 않는다). read()는 rentals 객체 또는 null.
 */
export function tapPrevious({ fetch, readFile }) {
  let raw = null;
  return {
    fetch: async (...args) => {
      const response = await fetch(...args);
      const text = response.text.bind(response);
      response.text = async () => {
        raw = await text();
        return raw;
      };
      return response;
    },
    readFile: (path) => {
      raw = readFile(path);
      return raw;
    },
    read: () => {
      try {
        const rentals = JSON.parse(String(raw))?.rentals;
        return rentals && typeof rentals === 'object' && !Array.isArray(rentals) ? rentals : null;
      } catch {
        return null;
      }
    },
  };
}

// 키가 없거나 일부러 끈 것은 오류로 세지 않는다
const EXPECTED_SKIPS = new Set(['no_key', 'no_sh']);

// 임대 한 줄(건수와 오류 종류만)
export function rentalsLine(rentals) {
  const { sh, myhome, jeonse, excluded } = rentals.sources;
  const skips = [['sh', sh.skipped], ['myhome', myhome.skipped], ['jeonse', jeonse.skipped]].filter(([, kind]) => kind);
  const kinds = [...new Set([...skips.map(([, kind]) => kind).filter((kind) => !EXPECTED_SKIPS.has(kind)), ...jeonse.errors])];
  const count = (tier) => rentals.notices.filter((notice) => notice.tier === tier).length;
  const { agree, contradict } = jeonse.official;
  const official = agree + contradict > 0 ? ` official_agree=${agree} official_contradict=${contradict}` : '';
  return `map rentals sh=${sh.count} carried=${sh.carried} myhome=${myhome.count}${myhome.carried ? ` myhome_carried=${myhome.carried}` : ''} main=${count(MAIN)} folded=${count(FOLDED)}`
    + ` excluded=${excluded} jeonse=${jeonse.compared}/${jeonse.complexes}${jeonse.carried ? ` jeonse_carried=${jeonse.carried}` : ''}${official} calls=${jeonse.calls} sec=${jeonse.seconds} errors=${kinds.length}`
    + `${kinds.length ? ` kinds=${kinds.join(',')}` : ''}`
    + `${skips.length ? ` skipped=${skips.map(([name, kind]) => `${name}:${kind}`).join(',')}` : ''}`;
}
