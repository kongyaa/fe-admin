// 던지기 진단용. 청약홈 공고 API가 종류별로 몇 건을 돌려주는지 건수만 출력한다(키와 본문은 출력하지 않는다).
const key = process.env.DATA_GO_KR_KEY ?? '';
const BASE = 'https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1';
const ops = ['getAPTLttotPblancDetail', 'getRemndrLttotPblancDetail', 'getOPTLttotPblancDetail'];
const variants = [
  ['none', {}],
  ['since_2026-10-01', { 'cond[RCRIT_PBLANC_DE::GTE]': '2026-10-01' }],
];
const auth = (value) => (value.startsWith('Infuser ') ? value : `Infuser ${value}`);

console.log(`key_present=${Boolean(key)} at=${new Date().toISOString()}`);
for (const op of ops) {
  for (const [label, params] of variants) {
    const query = new URLSearchParams({ page: '1', perPage: '5', returnType: 'JSON', ...params });
    try {
      const response = await fetch(`${BASE}/${op}?${query}`, {
        headers: { Authorization: auth(key), Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      });
      const text = await response.text();
      let body = null;
      try { body = JSON.parse(text); } catch {}
      const latest = Array.isArray(body?.data) ? body.data.map((row) => row.RCRIT_PBLANC_DE).filter(Boolean).sort().pop() : null;
      console.log(`${op} ${label} status=${response.status} totalCount=${body?.totalCount ?? '-'} matchCount=${body?.matchCount ?? '-'} rows=${body?.data?.length ?? '-'} latestOnPage=${latest ?? '-'} json=${Boolean(body)}`);
    } catch (error) {
      console.log(`${op} ${label} fetch_failed=${error?.name}`);
    }
  }
}
