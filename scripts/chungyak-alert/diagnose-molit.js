// 던지기 진단용. 청약홈 APT 공고 상세의 필드 이름과, 값이 Y/N 같은 짧은 코드인 필드의 값 분포만 출력한다(키와 공고 본문은 출력하지 않는다).
const key = process.env.DATA_GO_KR_KEY ?? '';
const BASE = 'https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1';
const auth = (value) => (value.startsWith('Infuser ') ? value : `Infuser ${value}`);

console.log(`key_present=${Boolean(key)} at=${new Date().toISOString()}`);
const query = new URLSearchParams({ page: '1', perPage: '300', returnType: 'JSON', 'cond[RCRIT_PBLANC_DE::GTE]': '2026-01-01' });
const response = await fetch(`${BASE}/getAPTLttotPblancDetail?${query}`, {
  headers: { Authorization: auth(key), Accept: 'application/json' },
  signal: AbortSignal.timeout(30000),
});
const body = await response.json().catch(() => null);
const rows = Array.isArray(body?.data) ? body.data : [];
console.log(`status=${response.status} rows=${rows.length}`);
const fields = new Map();
for (const row of rows) {
  for (const [name, value] of Object.entries(row)) {
    const entry = fields.get(name) ?? { present: 0, codes: new Map(), long: 0 };
    if (value !== null && value !== '') entry.present += 1;
    const text = String(value ?? '');
    if (text.length <= 2) entry.codes.set(text, (entry.codes.get(text) ?? 0) + 1);
    else entry.long += 1;
    fields.set(name, entry);
  }
}
for (const [name, entry] of [...fields.entries()].sort()) {
  const codes = entry.long === 0 ? ` codes=${[...entry.codes.entries()].map(([code, count]) => `${code || '∅'}:${count}`).join(',')}` : '';
  console.log(`field ${name} present=${entry.present}${codes}`);
}
