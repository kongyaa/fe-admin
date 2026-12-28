import { MAX_WEEKS } from './history.js';
import { CLOSE } from './prices.js';

// 점검 결과를 짧은 한국어 요약(Markdown)으로 만든다. 공개 화면에 남으므로 이름과 숫자만 쓴다.

export const LOOK = '살펴볼 것';
const MAX_ITEMS = 15;

// 공고 이름은 밖에서 온 글이라 표·링크·HTML로 읽히지 않게 한다
export const escapeMd = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/([\\`*_[\]|~#!])/g, '\\$1');

// 항목의 상태 한마디
export function statusOf(part) {
  if (part.missing) return '자료 없음';
  if (part.items.length > 0) return LOOK;
  if (part.checked > 0) return part.few ? '아직 부족' : '괜찮음';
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

export function historyNotes({ state, detail, dropped }) {
  const kind = detail ? ` (${detail})` : '';
  const notes = [];
  if (state !== 'loaded') notes.push(`${STATE_TEXT[state]}${kind}`);
  else if (detail) notes.push(`가장 최근 기록을 쓸 수 없어${kind} 그 앞의 기록에서 이어 갑니다. 그사이의 결과는 빠졌습니다.`);
  if (dropped > 0) notes.push(`이전 기록에서 깨진 항목 ${dropped}개를 뺐습니다.`);
  return notes;
}

const share = (value) => `${Math.round(value * 1000) / 10}%`;

function detailLines(part) {
  const lines = [];
  if (part.missing) lines.push(part.missing);
  if (part.id === 'price' && part.checked > 0) {
    lines.push(part.few ? `아직 부족합니다: 견준 블록 ${part.checked}곳(5곳부터 오차를 냅니다).`
      : `오차의 중간값 ${share(part.medianError)}, ${share(CLOSE)} 안에 든 비율 ${share(part.withinShare)}`);
  }
  if (part.id === 'window') {
    for (const [stage, item] of Object.entries(part.byStage)) {
      const missed = item.missMonths.length ? `, 빗나간 달 수 ${item.missMonths.map((months) => (months > 0 ? `+${months}` : months)).join(', ')}` : '';
      lines.push(`${stage}: 채점 ${item.checked}, 맞음 ${item.matched}${missed}${item.medianMiss === null ? '' : ` (중간값 ${item.medianMiss}개월)`}`);
    }
    const waiting = Object.entries(part.waitingByStage).sort((a, b) => b[1] - a[1]).map(([stage, count]) => `${stage} ${count}`);
    if (waiting.length) lines.push(`공고를 기다리는 예측: ${waiting.join(', ')}`);
  }
  const reasons = Object.entries(part.notCheckable.reasons).sort((a, b) => b[1] - a[1]);
  if (reasons.length) lines.push(`맞춰 볼 수 없음: ${reasons.map(([reason, count]) => `${reason} ${count}`).join(', ')}`);
  return [...lines, ...part.notes];
}

/**
 * report: { today, site: { generatedAt, ageDays }, history: { state, detail, dropped, startedAt, weeks }, previous: 지난 결과 | null, parts }
 */
export function renderMarkdown(report) {
  const { site, history, previous, parts } = report;
  const cell = (id, part) => {
    const old = previous?.parts?.[id];
    return old && !part.missing ? `${old.matched}/${old.checked}` : '-';
  };
  const lines = [
    `# 청약 지도 정확도 점검 ${report.today}`,
    '',
    `사이트 자료: ${escapeMd(site.generatedAt ?? '만든 시각 모름')}. 기록: ${history.startedAt}부터 ${history.weeks}번째(최대 ${MAX_WEEKS}주).`,
  ];
  const notes = [...report.notes];
  if (notes.length) lines.push('', ...notes.map((note) => `> **${LOOK}** ${escapeMd(note)}`).flatMap((line, i) => (i ? ['>', line] : [line])));
  lines.push('', '| 항목 | 맞음/맞춰 봄 | 지난번 | 맞춰 볼 수 없음 | 기다리는 예측 | 상태 |', '| --- | --- | --- | --- | --- | --- |');
  for (const part of parts) {
    lines.push(`| ${escapeMd(part.title)} | ${part.missing ? '-' : `${part.matched}/${part.checked}`} | ${cell(part.id, part)} | ${part.notCheckable.total} | ${part.waiting || '-'} | ${statusOf(part)} |`);
  }
  for (const part of parts) {
    lines.push('', `## ${escapeMd(part.title)}`, '');
    lines.push(...detailLines(part).map((line) => `- ${escapeMd(line)}`));
    if (part.items.length) {
      lines.push('', `**${LOOK} ${part.items.length}건**`, '');
      lines.push(...part.items.slice(0, MAX_ITEMS).map((item) => `- ${escapeMd(item)}`));
      if (part.items.length > MAX_ITEMS) lines.push(`- 외 ${part.items.length - MAX_ITEMS}건은 report.json에 있습니다`);
    }
  }
  return `${lines.join('\n')}\n`;
}
