// db-driver.test.js가 자식 프로세스로 돌린다: 답이 멈춘 DB를 쓰는 실제 진입점(마이그레이션, 지도 빌드)이 스스로 끝나는지 본다.
// 쓰는 법: node stalled-child.js <migrate|map> <DB 주소> <인증서 파일> <작업 폴더>. node --test가 인자 없이 부르면 아무것도 하지 않는다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/pipeline/build-map.js';
import { connectPostgres } from '../src/store/db.js';
import { migrate } from '../src/store/migrate.js';
import { openTradeStore } from '../src/store/trade-store.js';
import { itemXml, bodyXml } from './molit-xml.js';

const [entry, url, caFile, dir] = process.argv.slice(2);
const env = { CHUNGYAK_DB_URL: url, DATA_GO_KR_KEY: 'k' };
const stalled = { connect: (address) => connectPostgres(address, { ca: readFileSync(caFile, 'utf8') }), callTimeoutMs: 1000 };

const DETAIL = {
  HOUSE_MANAGE_NO: '1', PBLANC_NO: '1', HOUSE_SECD: '01', HOUSE_NM: '하남교산 A-2BL 가상 단지', SUBSCRPT_AREA_CODE_NM: '경기', HSSPLY_ADRES: '경기도 하남시 천현동 일원',
  RCRIT_PBLANC_DE: '2025-03-31', PBLANC_URL: 'https://www.applyhome.co.kr/1', GNRL_RNK1_CRSPAREA_RCPTDE: '2025-05-08', GNRL_RNK1_CRSPAREA_ENDDE: '2025-05-09',
};
// 네트워크 없이 답한다
async function fetch(address) {
  const { hostname, pathname } = new URL(address);
  if (hostname === 'apis.data.go.kr') return new Response(bodyXml([itemXml()]));
  const data = pathname.endsWith('getAPTLttotPblancDetail') ? [DETAIL]
    : pathname.endsWith('getAPTLttotPblancMdl') ? [{ HOUSE_TY: '084.9800A', LTTOT_TOP_AMOUNT: '64,000', SUPLY_HSHLDCO: 100 }] : [];
  return Response.json({ totalCount: data.length, data });
}

const entries = {
  migrate: () => migrate({ env, ...stalled }),
  map: () => run({
    argv: [
      '--out', join(dir, 'projects.json'), '--seoul-file', join(dir, 'seoul.xlsx'), '--previous', join(dir, 'none.json'), '--no-sh',
      '--newtowns', fileURLToPath(new URL('../data/newtowns.yaml', import.meta.url)),
    ],
    env,
    fetch,
    now: new Date('2026-11-10T03:00:00Z'),
    openStore: (options) => openTradeStore({ ...options, ...stalled }),
  }),
};
if (entry) process.exitCode = await entries[entry]();
