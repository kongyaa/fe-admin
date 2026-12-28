import { MAX_WEEKS } from './history.js';
import { MIN_CASES } from './part.js';
import { CLOSE } from './prices.js';

// 점검 결과를 짧은 한국어 요약(Markdown)으로 만든다. 공개 화면에 남으므로 이름과 숫자만 쓴다.

export const LOOK = '살펴볼 것';
const MAX_ITEMS = 15;

// 공고 이름은 밖에서 온 글이라 표·링크·HTML로 읽히지 않게 한다.
// 주소, 메일, @이름, GH-번호는 기호를 막아도 저절로 링크가 되므로 사이에 보이지 않는 칸(U+200B)을 넣는다
const AUTOLINK = /:(?=\/\/)|(?<=\bwww)(?=\.)|(?<=\b(?:mailto|xmpp):)|@|(?<=\bGH)(?=-\d)/gi;
export const escapeMd = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(AUTOLINK, (found) => `${found}\u200B`).replace(/([\\`*_[\]|~#!])/g, '\\$1');

// 항목의 상태 한마디
export function statusOf(part) {
  if (part.missing) return '자료 없음';
  if (part.held) return '채점 보류';
  if (part.items.length > 0) return LOOK;
  if (part.kind === 'coverage') return part.checked > 0 ? '모두 읽음' : '공고 없음';
  if (part.checked > 0 || part.settled > 0) return part.few ? '아직 부족' : '괜찮음';
  return part.waiting > 0 ? '기록 쌓는 중' : '맞춰 볼 것 없음';
}

const STATE_TEXT = {
  loaded: null,
  first: '이전 기록이 없어 새로 시작했습니다(첫 실행).',
  none: '이전 기록을 읽지 않고 돌렸습니다.',
  missing: '이전 실행에 기록 파일이 없어 새로 시작했습니다. 그동안 적어 둔 예측은 이어지지 않습니다.',
  expired: '이전 기록의 보관 기간이 지나 새로 시작했습니다. 그동안 적어 둔 예측은 이어지지 않습니다.',
  malformed: '이전 기록을 읽을 수 없어 새로 시작했습니다. 그동안 적어 둔 예측은 이어지지 않습니다.',
};

// 기록에서 비어 있어 새로 시작한 부분의 이름
const SECTION_NAMES = {
  prices: '오늘 기준 시세', noticePrices: '공고 당시 시세', windows: '예상 시기', plans: '보도된 계획', chances: '단계별 비율',
};

export function historyNotes({
  state, detail, dropped, reset = [],
}) {
  const kind = detail ? ` (${detail})` : '';
  const notes = [];
  if (state !== 'loaded') notes.push(`${STATE_TEXT[state]}${kind}`);
  else if (detail) notes.push(`가장 최근 기록을 쓸 수 없어${kind} 그 앞의 기록에서 이어 갑니다. 그사이의 결과는 빠졌습니다.`);
  if (dropped > 0) notes.push(`이전 기록에서 깨진 항목 ${dropped}개를 뺐습니다.`);
  if (reset.length > 0) notes.push(`이전 기록에 없거나 읽을 수 없는 부분은 새로 시작했습니다: ${reset.map((key) => SECTION_NAMES[key]).join(', ')}. 나머지는 이어 갑니다.`);
  return notes;
}

const share = (value) => `${Math.round(value * 1000) / 10}%`;

const counts = (map, format) => Object.entries(map).map(([key, value]) => format(key, value)).join(', ');
const signed = (months) => (months > 0 ? `+${months}` : months);

function windowLines(part) {
  const lines = Object.entries(part.byStage).map(([stage, item]) => {
    const missed = item.missMonths.length ? `, 빗나간 달 수 ${item.missMonths.map(signed).join(', ')}` : '';
    return `${stage}: 채점 ${item.checked}, 맞음 ${item.matched}${missed}${item.medianMiss === null ? '' : ` (중간값 ${item.medianMiss}개월)`}`;
  });
  if (part.overdue) {
    lines.push(`기간이 끝났는데 공고가 없는 예측 ${part.overdue}${part.overdueMedian === null ? '' : `, 지금까지 늦은 달 수의 중간값 ${part.overdueMedian}개월`}`);
    lines.push(...Object.entries(part.overdueByStage).sort((a, b) => b[1].count - a[1].count)
      .map(([stage, item]) => `${stage}: 기간 지난 예측 ${item.count}, ${item.medianMonths === null ? `늦은 달 수 ${item.months.join(', ')}` : `중간값 ${item.medianMonths}개월, 가장 늦은 것 ${Math.max(...item.months)}개월`}`));
  }
  if (part.waiting) lines.push(`기간이 남은 예측 ${part.waiting}: ${counts(part.waitingByStage, (stage, count) => `${stage} ${count}`)}`);
  if (part.rolling) lines.push(`매주 오늘부터 다시 잡는 기간(채점하지 않음) ${part.rolling}`);
  const { waiting, early } = part.far;
  if (waiting || early.length) {
    lines.push(`'36개월 밖'이라고 한 사업 ${waiting}${early.length ? `, 그보다 먼저 공고가 난 곳 ${early.length}: ${early.join(', ')} 이르게` : ''}. 틀릴 때만 드러나므로 맞음/맞춰 봄에 넣지 않습니다.`);
  }
  if (part.latest) lines.push(`맞음은 처음 보도된 계획으로 정합니다. 공고 전 마지막 보도로 보면 ${part.latest.matched}/${part.latest.checked}입니다.`);
  if (part.postponed) lines.push(`처음 보도보다 뒤로 미뤄진 계획 ${part.postponed}`);
  return lines;
}

function chanceLines(part) {
  const lines = [];
  const group = (key, item) => `${key} ${item.count}곳 중 기대 ${item.expected.toFixed(1)}`;
  if (part.settled) {
    lines.push(`기간이 다 찬 사업 ${part.settled}곳: 기대 ${part.expected.toFixed(1)}곳, 실제 공고 ${part.actual}곳`);
    lines.push(...Object.entries(part.byKey).map(([key, item]) => `${group(key, item)}, 실제 ${item.actual}`));
  }
  if (part.waiting) lines.push(`기간이 차기를 기다리는 사업 ${part.waiting}(첫 결과 ${part.firstDue}): ${counts(part.waitingByKey, group)}`);
  return lines;
}

function detailLines(part) {
  const lines = [];
  if (part.missing) return [part.missing];
  if (part.held) lines.push('이번 자료로는 채점하지 않았습니다. 아래는 지난 기록의 결과입니다.');
  if (part.medianError !== undefined) lines.push(`오차의 중간값 ${share(part.medianError)}, ${share(CLOSE)} 안에 든 비율 ${share(part.withinShare)}`);
  else if (part.few && part.checked) lines.push(`아직 부족합니다: 맞춰 본 것 ${part.checked}(${MIN_CASES}부터 판단합니다).`);
  if (part.byStage) lines.push(...windowLines(part));
  if (part.byKey) lines.push(...chanceLines(part));
  if (part.gone) lines.push(`사이트에서 사라진 예측 ${part.gone}. 8주 넘게 보이지 않으면 닫습니다.`);
  const reasons = Object.entries(part.notCheckable.reasons).sort((a, b) => b[1] - a[1]);
  if (reasons.length) lines.push(`맞춰 볼 수 없음: ${reasons.map(([reason, count]) => `${reason} ${count}`).join(', ')}`);
  return [...lines, ...part.notes];
}

const score = (part) => {
  if (part.missing) return '-';
  if (part.kind === 'chance') return part.settled ? `실제 ${part.actual}, 기대 ${part.expected.toFixed(1)}` : '-';
  return `${part.matched}/${part.checked}`;
};

/**
 * report: { today, site: { generatedAt, ageDays }, history: { state, detail, dropped, startedAt, weeks }, previous: 지난 결과 | null, parts }
 */
export function renderMarkdown(report) {
  const { site, history, previous, parts } = report;
  const cell = (id, part) => {
    const old = previous?.parts?.[id];
    return old && !part.missing && part.kind !== 'chance' ? `${old.matched}/${old.checked}` : '-';
  };
  const lines = [
    `# 청약 지도 정확도 점검 ${report.today}`,
    '',
    `사이트 자료: ${escapeMd(site.generatedAt ?? '만든 시각 모름')}. 기록: ${history.startedAt}부터 ${history.weeks}번째(최대 ${MAX_WEEKS}주).`,
  ];
  const notes = [...report.notes];
  if (notes.length) lines.push('', ...notes.map((note) => `> **${LOOK}** ${escapeMd(note)}`).flatMap((line, i) => (i ? ['>', line] : [line])));
  lines.push('', '| 항목 | 맞음/맞춰 봄 | 지난번 | 기간 지난 예측 | 기다리는 예측 | 맞춰 볼 수 없음 | 상태 |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const part of parts.filter(({ kind }) => kind !== 'coverage')) {
    lines.push(`| ${escapeMd(part.title)} | ${score(part)} | ${cell(part.id, part)} | ${part.overdue || '-'} | ${part.waiting || '-'} | ${part.notCheckable.total} | ${statusOf(part)} |`);
  }
  const coverage = parts.filter(({ kind }) => kind === 'coverage');
  if (coverage.length) {
    lines.push('', '**읽은 비율** (정확도가 아닙니다. 읽은 값이 공고문과 같은지는 이 점검으로 알 수 없습니다.)', '', '| 항목 | 읽음/전체 | 지난번 | 상태 |', '| --- | --- | --- | --- |');
    lines.push(...coverage.map((part) => `| ${escapeMd(part.title)} | ${score(part)} | ${cell(part.id, part)} | ${statusOf(part)} |`));
  }
  for (const part of parts) {
    const details = detailLines(part);
    if (!details.length && !part.items.length) continue;
    lines.push('', `## ${escapeMd(part.title)}`);
    if (details.length) lines.push('', ...details.map((line) => `- ${escapeMd(line)}`));
    if (part.items.length) {
      lines.push('', `**${LOOK} ${part.items.length}건**`, '');
      lines.push(...part.items.slice(0, MAX_ITEMS).map((item) => `- ${escapeMd(item)}`));
      if (part.items.length > MAX_ITEMS) lines.push(`- 외 ${part.items.length - MAX_ITEMS}건은 report.json에 있습니다`);
    }
  }
  return `${lines.join('\n')}\n`;
}
