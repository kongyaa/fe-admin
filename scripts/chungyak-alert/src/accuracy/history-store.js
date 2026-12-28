import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { AppError, fetchWithRetry, safeError } from '../util.js';
import { MAIN_ORIGIN, parseHistory } from './history.js';

// 기록을 읽고 쓰는 곳. 점검 코드는 아래 두 함수만 안다(나중에 Postgres로 바꿀 때 같은 꼴로 하나 더 만든다).
//   load() → { history: 기록 | null, state, detail, dropped }. 이어받을 기록이 없으면 history가 null이고 state가 이유다.
//   save(history) → 저장한다.
// state: loaded(이어받음), first(이전 실행 없음), missing(아티팩트 없음), expired(보관 기간 지남), malformed(읽을 수 없음), none(기록을 찾지 않음)
// 기록이 '없는 것'과 '확인하지 못한 것'은 다르다. GitHub에 물어보지 못했으면(네트워크, 권한, 5xx) load가 던져서 작업이 실패한다.
// 그때 새 기록으로 시작해 버리면 그것이 다음 주의 기록이 되어, 쌓아 둔 예측을 모두 잃는다.

export const HISTORY_FILE = 'history.json';
export const MAIN_ARTIFACT = 'chungyak-accuracy-history';
export const WORKFLOW_FILE = 'chungyak-accuracy.yml';
export const MAX_HISTORY_BYTES = 20 * 1024 * 1024;
// 아티팩트는 90일 보관이라 그 안의 주간 실행은 13번이다. 손으로 돌린 실행까지 조금 넉넉히 본다.
// 기록이 있는 실행만 센다. 기록 없이 실패한 실행이 이어져도 그 앞의 기록까지 간다(목록은 최대 100개)
const MAX_RUNS = 20;
const MAIN_EVENTS = ['schedule', 'workflow_dispatch'];

const nothing = (state, detail = null) => ({ history: null, state, detail, dropped: 0 });

function writeHistory(dir, history) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, HISTORY_FILE), `${JSON.stringify(history)}\n`);
}

// 로컬 실행과 시험용: 파일에서 읽는다. from이 없으면 기록 없이 시작한다
export function createFileStore({ from = null, dir }) {
  return {
    async load() {
      if (!from) return nothing('none');
      let text;
      try {
        text = readFileSync(from, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') return nothing('missing');
        throw error;
      }
      try {
        return { ...parseHistory(text), state: 'loaded', detail: null };
      } catch (error) {
        return nothing('malformed', safeError(error));
      }
    },
    async save(history) {
      writeHistory(dir, history);
    },
  };
}

function readZip(bytes) {
  let files;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        if (file.name !== HISTORY_FILE) return false;
        if (file.originalSize > MAX_HISTORY_BYTES) throw new AppError('history_too_large');
        return true;
      },
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError('history_zip');
  }
  if (!files[HISTORY_FILE]) throw new AppError('history_zip');
  return strFromU8(files[HISTORY_FILE]);
}

/**
 * GitHub Actions 아티팩트에서 읽는다. save는 dir에 파일만 쓰고, 올리는 일은 워크플로의 upload-artifact가 한다.
 * main에서 예약이나 수동으로 돌아 성공한 실행만 본다. 예외 하나: 채점 보류가 이어져 일부러 실패로 끝낸 실행(기록의 마지막 주에 stalled)은
 * 점검을 마치고 기록을 올렸으므로 이어받는다. 버리면 다른 항목이 그사이 적은 예측을 잃는다. 다른 까닭으로 실패한 실행은 보지 않는다. PR 실행은 셋으로 막는다: 실행의 종류(event)와 저장소(포크의 main 브랜치),
 * 아티팩트 이름(PR은 다른 이름으로 올린다), 기록 안의 origin.
 * 가장 최근 것이 없거나 깨졌으면 그 앞의 실행을 차례로 보고, 그때도 detail에 이유를 남긴다. 끝까지 없으면 새로 시작한다.
 */
export function createArtifactStore({
  fetch, token, repository, dir, apiUrl = 'https://api.github.com', runId = null, sleep,
}) {
  const request = (path) => fetchWithRetry(fetch, `${apiUrl}/repos/${repository}/actions/${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
  }, { kind: 'history', sleep });

  async function list(path, key) {
    const response = await request(path);
    let body;
    try {
      body = await response.json();
    } catch {
      throw new AppError('history_api');
    }
    if (!Array.isArray(body?.[key])) throw new AppError('history_api');
    return body[key];
  }

  async function fromRun(run) {
    const artifacts = await list(`runs/${run.id}/artifacts?name=${MAIN_ARTIFACT}`, 'artifacts');
    const named = artifacts.filter((item) => item?.name === MAIN_ARTIFACT);
    const live = named.find((item) => item.expired === false);
    if (!live) return nothing(named.length ? 'expired' : 'missing');
    if (live.size_in_bytes > MAX_HISTORY_BYTES) return nothing('malformed', 'history_too_large');
    let bytes;
    try {
      const response = await request(`artifacts/${live.id}/zip`);
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      const kind = safeError(error);
      if (kind === 'history_http_410') return nothing('expired');
      if (kind === 'history_http_404') return nothing('missing');
      throw error instanceof AppError ? error : new AppError('history_network');
    }
    try {
      const read = parseHistory(readZip(bytes));
      if (read.history.origin !== MAIN_ORIGIN) return nothing('malformed', 'history_origin');
      return { ...read, state: 'loaded', detail: null };
    } catch (error) {
      return nothing('malformed', safeError(error));
    }
  }

  return {
    async load() {
      const runs = (await list(`workflows/${WORKFLOW_FILE}/runs?branch=main&status=completed&per_page=100`, 'workflow_runs'))
        .filter((run) => run?.head_branch === 'main' && ['success', 'failure'].includes(run.conclusion) && MAIN_EVENTS.includes(run.event)
          && run.head_repository?.full_name === repository && String(run.id) !== String(runId))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      let failed = null;
      let candidates = 0;
      for (const run of runs) {
        if (candidates >= MAX_RUNS) break;
        const found = await fromRun(run);
        if (!['missing', 'expired'].includes(found.state)) candidates += 1;
        if (run.conclusion === 'failure' && !found.history?.weeks.at(-1)?.stalled) continue;
        if (found.history) return failed ? { ...found, detail: failed.detail ?? failed.state } : found;
        failed ??= found;
      }
      return failed ?? nothing('first');
    },
    async save(history) {
      writeHistory(dir, history);
    },
  };
}
