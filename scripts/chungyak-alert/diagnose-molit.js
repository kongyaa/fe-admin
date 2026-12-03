// 던지기 진단용. 2026년 수도권 청약홈 공고(APT, 무순위·재공급, 임의공급)의 공개 정보와 주택형별 분양가, 경쟁률 요약을 JSON 줄로 출력한다.
// 정답지(백테스트) 작성용. 키는 출력하지 않는다. 출력은 모두 공공데이터 API의 공개 값이다.
const key = process.env.DATA_GO_KR_KEY ?? '';
const auth = (value) => (value.startsWith('Infuser ') ? value : `Infuser ${value}`);
const DETAIL = 'https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1';
const CMPET = 'https://api.odcloud.kr/api/ApplyhomeInfoCmpetRtSvc/v1';
const REGIONS = new Set(['서울', '경기', '인천']);
const KINDS = [
  { kind: 'apt', op: 'getAPTLttotPblancDetail', mdl: 'getAPTLttotPblancMdl', cmpet: 'getAPTLttotPblancCmpet', since: '2026-01-01' },
  { kind: 'remainder', op: 'getRemndrLttotPblancDetail', mdl: 'getRemndrLttotPblancMdl', cmpet: 'getRemndrLttotPblancCmpet', since: '2026-01-01' },
  { kind: 'arbitrary', op: 'getOPTLttotPblancDetail', mdl: 'getOPTLttotPblancMdl', cmpet: 'getOPTLttotPblancCmpet', since: '20260101' },
];

async function get(base, op, params) {
  const query = new URLSearchParams({ page: '1', perPage: '1000', returnType: 'JSON', ...params });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${base}/${op}?${query}`, { headers: { Authorization: auth(key), Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (response.ok) {
        const body = await response.json();
        return Array.isArray(body?.data) ? body.data : [];
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

const num = (value) => {
  const parsed = Number(String(value ?? '').replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
};

console.log(`key_present=${Boolean(key)} at=${new Date().toISOString()}`);
let total = 0;
for (const spec of KINDS) {
  const rows = (await get(DETAIL, spec.op, { 'cond[RCRIT_PBLANC_DE::GTE]': spec.since })) ?? [];
  const scoped = rows.filter((row) => REGIONS.has(row.SUBSCRPT_AREA_CODE_NM));
  console.log(`kind=${spec.kind} rows=${rows.length} capital=${scoped.length}`);
  for (const row of scoped) {
    const ids = { 'cond[HOUSE_MANAGE_NO::EQ]': row.HOUSE_MANAGE_NO, 'cond[PBLANC_NO::EQ]': row.PBLANC_NO };
    const models = (await get(DETAIL, spec.mdl, ids)) ?? null;
    const cmpet = (await get(CMPET, spec.cmpet, { 'cond[HOUSE_MANAGE_NO::EQ]': row.HOUSE_MANAGE_NO })) ?? null;
    const own = (cmpet ?? []).filter((item) => item.HOUSE_MANAGE_NO === undefined || String(item.HOUSE_MANAGE_NO) === String(row.HOUSE_MANAGE_NO));
    const rank1 = own.filter((item) => item.PBLANC_NO === row.PBLANC_NO || item.PBLANC_NO === undefined).filter((item) => String(item.SUBSCRPT_RANK_CODE ?? '1') === '1');
    const sum = (list, field) => list.reduce((acc, item) => acc + (num(item[field]) ?? 0), 0);
    const rec = {
      kind: spec.kind,
      key: `${row.HOUSE_MANAGE_NO}-${row.PBLANC_NO}`,
      name: row.HOUSE_NM,
      secd: row.HOUSE_SECD,
      secdNm: row.HOUSE_SECD_NM,
      dtl: row.HOUSE_DTL_SECD_NM,
      region: row.SUBSCRPT_AREA_CODE_NM,
      addr: row.HSSPLY_ADRES,
      announced: row.RCRIT_PBLANC_DE,
      moveIn: row.MVN_PREARNGE_YM,
      units: num(row.TOT_SUPLY_HSHLDCO),
      builder: row.CNSTRCT_ENTRPS_NM,
      flags: { cap: row.PARCPRC_ULS_AT, renew: row.IMPRMN_BSNS_AT, pubDistrict: row.PUBLIC_HOUSE_EARTH_AT, bigLand: row.LRSCL_BLDLND_AT, speculative: row.SPECLT_RDN_EARTH_AT },
      models: models === null ? null : models.map((m) => ({ ty: m.HOUSE_TY, area: num(m.EXCLUSE_AR), price: num(m.LTTOT_TOP_AMOUNT) ?? num(m.SUPLY_AMOUNT), units: num(m.SUPLY_HSHLDCO) })),
      cmpet: cmpet === null ? null : { rows: cmpet.length, rank1Req: sum(rank1, 'REQ_CNT'), rank1Supply: sum(rank1, 'SUPLY_HSHLDCO'), allReq: sum(own, 'REQ_CNT'), allSupply: sum(own, 'SUPLY_HSHLDCO'), ownRows: own.length },
      url: row.PBLANC_URL,
    };
    console.log(`NOTICE ${JSON.stringify(rec)}`);
    total += 1;
  }
}
console.log(`done total=${total}`);
