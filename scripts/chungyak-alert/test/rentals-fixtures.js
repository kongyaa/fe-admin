// 임대 자료 시험용: SH RSS, 마이홈, 전월세 응답과 같은 형식의 작은 합성 자료(실제 공고가 아니다).

let encodeTable = null;

// Node에는 EUC-KR 인코더가 없어 디코더로 표를 거꾸로 만든다
export function toEucKr(text) {
  if (!encodeTable) {
    encodeTable = new Map();
    const decoder = new TextDecoder('euc-kr');
    for (let high = 0xa1; high <= 0xfe; high += 1) {
      for (let low = 0xa1; low <= 0xfe; low += 1) {
        const char = decoder.decode(Uint8Array.of(high, low));
        if (char.length === 1 && char !== '\ufffd') encodeTable.set(char, [high, low]);
      }
    }
  }
  return Buffer.from([...text].flatMap((char) => (char.codePointAt(0) < 0x80 ? [char.codePointAt(0)] : encodeTable.get(char) ?? [0x3f])));
}

const escapeXml = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// lines는 본문 줄(문단마다 <p>), html을 주면 그대로 쓴다
export function shItem({
  seq, title, lines = [], html = null, pubDate = 'Mon, 21 Dec 2026 02:00:00 GMT',
}) {
  const body = html ?? lines.map((line) => `<p>${line}</p>`).join('\r\n');
  return `<item><title>${escapeXml(title)}</title>`
    + `<link>http://www.i-sh.co.kr/main/lay2/program/S1T294C295/www/brd/m_241/view.do?seq=${seq}</link>`
    + `<content:encoded>${escapeXml(body)}</content:encoded><pubDate>${pubDate}</pubDate></item>`;
}

export function shFeed(items, encoding = 'EUC-KR') {
  return `<?xml version="1.0" encoding="${encoding}"?><rss version="2.0"><channel><title>공고 및 공지</title>`
    + `<link>http://www.i-sh.co.kr/list.do</link>${items.map(shItem).join('')}</channel></rss>`;
}

export const LEASE_ITEM = {
  seq: '900001',
  title: '제61차 장기전세주택 입주자 모집공고(2026.12.21. 공고)',
  lines: [
    '■ 모집공고일 : 2026. 12. 21.( 월 )',
    '■ 공급호수 : 총 1,234 세대 ( 예비입주자 모집 포함 )',
    '■ 신청자격',
    '○ 모집공고일 (2026.12.21.) 기준 서울특별시에 거주하는 무주택세대구성원',
    '○ 세부 자격요건은 공고문 참고',
    '■ 청약신청 일정 ( 인터넷 및 방문 )',
    '○ [1 순위 ] 2027. 1. 14.( 목 ) 10:00 ~ 2027. 1. 15.( 금 ) 17:00 (12:00 ~ 13:00 점심시간 제외 )',
    '○ [2 순위 ] 2027. 1. 18.( 월 ) 10:00 ~ 17:00 (12:00 ~ 13:00 점심시간 제외 )',
    '○ [3&middot;4 순위 ] 2027. 1. 19.( 화 ) 10:00 ~ 17:00',
    '※ 순위별 청약접수 결과는 아래 일정으로 게시합니다 .',
    '- 1 순위 청약접수 결과 및 2 순위 신청가능여부 : 2027. 1. 18.( 월 ) 오전 9 시 이후',
    '■ 서류심사대상자 발표 : 2027. 2. 17.( 수 ) 16:00 이후',
    '■ 서류심사대상자 서류제출기간 : 2027. 2. 22.( 월 ) ~ 2027. 2. 24.( 수 ) ( 등기우편 접수만 인정 )',
    '■ 당첨자 발표 : 2027. 7. 16.( 금 ) 16:00 이후',
    '■ 계약기간 : 2027. 8. 2.(월) ~ 8. 4.(수)',
    '■ 입주기간 : 2027. 9. 1.(수) ~ 2027. 10. 30.(토)',
  ],
};

export const HAPPY_ITEM = {
  seq: '900002',
  title: '2026년 7차 행복주택 입주자 모집공고(2026.12.23. 공고)',
  lines: [
    '■ 모집공고일 : 2026. 12. 23. ( 수 )',
    '■ 공급호수 : 재공급 86 호',
    '■ 신청자격 : 대학생 , 청년 , 신혼부부 , 고령자',
    '■ 접수일',
    '○ 인터넷 접수 : 2027. 1. 11.( 월 ) 10:00 ~ 1. 13.( 수 ) 17:00',
    '○ 방문 접수 : 2027. 1. 12.( 화 ) ~ 1. 13.( 수 ) 10:00 ~ 17:00',
    '■ 당첨자발표 : 2027.05.28.( 금 ) 예정',
  ],
};

export const NEWS_ITEM = { seq: '900003', title: '제60차 장기전세주택(2025.12.15.공고) 예비 6차 입주대상자 발표', lines: ['본문'] };

export function myhomeRow(extra = {}) {
  return {
    pblancId: '500', houseSn: 1, sttusNm: '일반공고', pblancNm: '하남감일 가상단지 국민임대주택 예비입주자 모집공고', suplyInsttNm: 'LH',
    houseTyNm: '아파트', suplyTyNm: '국민임대', beforePblancId: '', rcritPblancDe: '20261210', przwnerPresnatnDe: '20270320',
    url: 'https://apply.lh.or.kr/x?panId=1', pcUrl: 'https://www.myhome.go.kr/x?pblancId=500', hsmpNm: '하남감일 가상단지',
    brtcNm: '경기도', signguNm: '하남시', fullAdres: '경기도 하남시 감이동 100', totHshldCo: 700, sumSuplyCo: 60,
    rentGtn: 31250000, mtRntchrg: 265460, beginDe: '20270105', endDe: '20270107', ...extra,
  };
}

export const myhomeBody = (rows, extra = {}) => JSON.stringify({
  response: { header: { resultCode: '00', resultMsg: 'NORMAL SERVICE' }, body: { totalCount: rows.length, numOfRows: 100, pageNo: 1, item: rows, ...extra } },
});

export function rentItem(extra = {}) {
  const values = {
    aptNm: '가상1단지', umdNm: '마곡동', jibun: '1', excluUseAr: '59.9', deposit: '60,000', monthlyRent: '0', contractType: '신규',
    dealYear: '2026', dealMonth: '11', dealDay: '3', buildYear: '2015', floor: '7', ...extra,
  };
  return `<item>${Object.entries(values).map(([tag, value]) => `<${tag}>${value}</${tag}>`).join('')}</item>`;
}

export const rentXml = (items) => '<?xml version="1.0"?><response><header><resultCode>000</resultCode><resultMsg>OK</resultMsg></header>'
  + `<body><items>${items.join('')}</items><numOfRows>1000</numOfRows><pageNo>1</pageNo><totalCount>${items.length}</totalCount></body></response>`;
