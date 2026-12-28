# 실거래 저장소(Postgres)

분양 예정 지도의 분양 성과(`docs/MAP.md`)가 쓰는 국토부 실거래를 Postgres(Supabase 무료)에 쌓고, 다음 빌드부터 먼저 읽는다.
접속 주소가 없거나 DB가 멈추면 지금처럼 API로만 돈다. DB 때문에 지도 빌드가 실패하는 일은 없다.

## 무엇을 쌓나

전용 스키마 `chungyak`(`src/store/schema.sql`)에 표 두 개. 공개 자료인 실거래와 받은 기록뿐이고 개인정보는 없다.

- `fetch_ledger`: 종류(`sale` 매매, `presale` 분양권)와 `시군구코드-YYYYMM`마다 마지막으로 받은 시각, 건수, 해석 버전, 마지막 시도와 오류 종류.
- `trades`: 해석한 거래. API에서 바로 받은 행과 필드·타입·순서가 똑같이 되살아난다(다르면 저장하지 않는다, `src/store/trade-rows.js`).
  `src/sources/molit.js`의 해석을 바꾸면 `parserVersion`을 올린다. 옛 버전으로 저장한 달은 다시 받는다.

## 다시 받는 주기

| 달 | 주기 |
|---|---|
| 이번 달과 지난 2개월 | 하루 한 번(KST 날짜 기준) |
| 3~12개월 전 | 30일(달마다 ±20%로 흩뿌림) |
| 그보다 오래된 달 | 180일(±20%) |

- API가 실패하면 저장된 값을 쓴다(`stale`). 저장된 값이 없으면 지금과 같은 오류다.
- 저장된 거래가 있는데 0건이 오면 바꾸지 않고, 서로 다른 사흘 이어지면 받아들인다. 처음부터 0건인 달도 사흘 동안은 날마다 확인한다.
- 저장된 달을 다시 받는 데는 분양권 시간 예산(`market.presale.budgetMs`)의 절반까지만 쓴다. 남은 달은 저장된 값을 쓰고 다음 실행에서 받는다.
- 저장은 분양 성과를 다 만든 뒤 달 단위로 통째로 바꾼다(60초까지, 남으면 다음 실행).

로그는 빌드 끝의 한 줄이고 건수와 오류 종류만 남긴다.

- `db=off`: 접속 주소 없음. `db=down kind=db_connect ...`: 연결하지 못해 API로 돎.
- `db=ok hit=79 refreshed=18 stale=0 written=18`: 저장된 달 79, 새로 받은 달 18, 오래됐지만 쓴 달 0, 저장한 달 18.
  뒤에 `empty`(보류한 0건), `unsaved`(저장하지 않은 달), `write_error`, `api_errors`, `mode=read_only`가 있을 때만 붙는다.

## 켜기

1. https://supabase.com 에 가입하고 프로젝트를 만든다. 지역은 서울(`ap-northeast-2`). 데이터베이스 비밀번호는 비밀번호 관리자에 둔다.
2. 프로젝트 화면의 Connect에서 **Session pooler** 주소(포트 5432)를 복사한다. Direct connection은 IPv6라 GitHub Actions에서 닿지 않는다.
   비밀번호에 `@ : / # %` 같은 글자가 있으면 퍼센트 인코딩한다(`@` → `%40`).
3. 저장소 Settings > Secrets and variables > Actions에 `CHUNGYAK_DB_URL`로 등록하고 `chungyak-map`을 `main`에서 수동 실행한다.
   로그의 `migrate=ok`와 `db=ok ... written=`을 확인한다. 첫 실행은 모두 새로 받고 다음 날부터 최근 달만 받는다.
4. SQL Editor에서 아래로 읽기 전용 역할을 만든다. 주소는 2번 주소에서 사용자(`postgres` → `chungyak_ro`, 뒤의 `.프로젝트` 부분은 그대로)와 비밀번호만 바꿔
   `CHUNGYAK_DB_URL_RO`로 등록한다. PR 빌드는 이것만 받아 쓰기를 하지 않는다.

```sql
create role chungyak_ro login password '<비밀번호>' bypassrls;
alter role chungyak_ro set default_transaction_read_only = on;
grant usage on schema chungyak to chungyak_ro;
grant select on all tables in schema chungyak to chungyak_ro;
```

`bypassrls`가 있어야 한다. 표에 RLS만 켜고 정책을 두지 않아, 없으면 오류 없이 0행만 보인다. 볼 수 있는 표는 `grant`한 것뿐이다.
표를 새로 더하면 마지막 줄을 다시 실행한다. Project Settings의 Data API에서 `chungyak` 스키마를 노출하지 않는다.

연결은 늘 TLS로 하지만 서버 인증서의 발급자는 확인하지 않는다(풀러 인증서가 Supabase 자체 발급).

## 끄기

Secret `CHUNGYAK_DB_URL`·`CHUNGYAK_DB_URL_RO`를 지우면 다음 실행부터 `db=off`다. 자료까지 지우려면 SQL Editor에서 `drop schema chungyak cascade;`를 실행한다(되돌릴 수 없지만 모두 다시 받을 수 있는 자료다).

## 용량 확인

무료 한도는 데이터베이스 500MB다. 거래 한 건은 색인까지 약 220바이트(PGlite에서 지어낸 9만 건으로 잰 값)라 45만 건이 약 100MB다.
달을 바꿔 쓸 때 지운 행의 자리는 autovacuum이 다시 쓰므로 실제 크기는 이보다 조금 클 수 있다.

```sql
select pg_size_pretty(pg_database_size(current_database())) as total,
  pg_size_pretty(pg_total_relation_size('chungyak.trades')) as trades,
  (select count(*) from chungyak.trades) as rows,
  (select count(*) from chungyak.fetch_ledger) as months;
```
