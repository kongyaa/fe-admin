// 던지기 진단용. 청약홈 경쟁률 API 후보 주소가 응답하는지와 필드 이름만 출력한다(키와 공고 본문은 출력하지 않는다).
const key = process.env.DATA_GO_KR_KEY ?? '';
const auth = (value) => (value.startsWith('Infuser ') ? value : `Infuser ${value}`);
const candidates = [
  'ApplyhomeInfoCmpetRtSvc/v1/getAPTLttotPblancCmpet',
  'ApplyhomeInfoCmpetRtSvc/v1/getAptLttotPblancCmpet',
  'ApplyhomeInfoCmpetRtSvc/v1/getRemndrLttotPblancCmpet',
  'ApplyhomeInfoCmpetRtSvc/v1/getOPTLttotPblancCmpet',
  'ApplyhomeInfoCmpetRtSvc/v1/getAPTSpsplyReqstStus',
  'ApplyhomeInfoCmpetRtSvc/v1/getAPTLttotPblancScore',
];

console.log(`key_present=${Boolean(key)} at=${new Date().toISOString()}`);
for (const path of candidates) {
  const query = new URLSearchParams({ page: '1', perPage: '50', returnType: 'JSON' });
  try {
    const response = await fetch(`https://api.odcloud.kr/api/${path}?${query}`, {
      headers: { Authorization: auth(key), Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch {}
    const rows = Array.isArray(body?.data) ? body.data : [];
    const fields = rows[0] ? Object.keys(rows[0]).sort().join(',') : '-';
    console.log(`${path} status=${response.status} totalCount=${body?.totalCount ?? '-'} rows=${rows.length} fields=${fields}`);
  } catch (error) {
    console.log(`${path} fetch_failed=${error?.name}`);
  }
}
