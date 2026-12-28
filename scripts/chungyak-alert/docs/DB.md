# 실거래 저장소(Postgres)

분양 예정 지도의 분양 성과와 홈의 분양 시세 비교(`docs/MAP.md`)가 쓰는 국토부 매매·분양권 실거래를 Postgres(Supabase 무료)에 쌓고, 다음 빌드부터 먼저 읽는다.
접속 주소가 없거나 DB가 멈추면 지금처럼 API로만 돈다. DB 때문에 지도 빌드가 실패하는 일은 없다.
임대 메뉴의 전월세 실거래는 아직 쌓지 않는다.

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
  연결이 안 되거나 시간이 초과된 API는 이번 실행에서 저장된 값이 있는 달에 대해 다시 묻지 않는다.
- 저장된 거래가 있는데 0건이 오면 바꾸지 않고, 서로 다른 사흘 이어지면 받아들인다. 처음부터 0건인 달도 사흘 동안은 날마다 확인한다.
- 저장된 달을 다시 받는 데는 분양 성과가 분양권 시간 예산(`market.presale.budgetMs`)의 절반, 홈이 30초까지만 쓴다. 남은 달은 저장된 값을 쓰고 다음 실행에서 받는다.
  마지막 시도가 오래된 달부터 받으므로 늘 밀리는 달은 없다.
- 분양 성과와 홈은 저장소 하나를 함께 쓴다. 분양 성과가 읽거나 받은 달을 홈이 다시 읽거나 받지 않는다.
- 저장은 분양 성과와 홈이 각각 끝날 때 달 단위로 통째로 바꾼다. 그 사이에는 연결을 닫아 둔다.
- DB를 읽고 쓰는 시간은 한 실행에 모두 합쳐 80초까지다(그중 읽기는 30초). 남은 저장은 다음 실행으로 미룬다.
  15초 안에 답이 없는 연결은 소켓까지 끊고 DB를 끈다. 가장 느린 경우에도 빌드 95초와 닫기 6초, 마이그레이션 18초를 더해 2분 안쪽이다.

로그는 `Build projects.json` 단계 끝의 한 줄(`map home ...` 다음, `map network_causes ...` 앞)이고 건수와 오류 종류만 남긴다.

- `db=off`: 접속 주소 없음. `db=down kind=db_connect ...`: 연결하지 못해 API로 돎.
- `db=ok hit=79 refreshed=18 stale=0 written=18`: 저장된 달 79, 새로 받은 달 18, 오래됐지만 쓴 달 0, 저장한 달 18.
  뒤에 `empty`(보류한 0건), `unsaved`(저장하지 않은 달), `write_error`, `api_errors`, `mode=read_only`가 있을 때만 붙는다.

오래된 저장 값을 쓴 시세는 출력에도 남는다. 그 시점(`market.atNotice`·`market.now`), 홈의 시세 비교(`home.price[].basis`)와 경쟁률의 시세(`home.rates[].market`),
`sources.performance`에 `staleTrades: { months, fetchedOn }`(그런 달 수, 그중 가장 오래전에 받은 KST 날짜)가 붙는다. 없으면 붙지 않는다.
달 수에는 0건이라 날마다 확인하는 달도 든다. 사이트는 그 숫자의 근거 끝에 `12월 28일에 받은 실거래`라고 적는다.

## 켜기

1. https://supabase.com 에 가입하고 프로젝트를 만든다. 지역은 서울(`ap-northeast-2`). 데이터베이스 비밀번호는 비밀번호 관리자에 둔다.
2. 프로젝트 화면의 Connect에서 **Session pooler** 주소(포트 5432)를 복사하고, 주소 안의 `[YOUR-PASSWORD]`를 대괄호까지 지우고 1번의 비밀번호로 바꾼다. Direct connection은 IPv6라 GitHub Actions에서 닿지 않는다.
   Transaction pooler(6543)는 연결 설정이 유지되지 않아 받지 않는다(`db_port`).
   비밀번호에 `@ : / # %` 같은 글자가 있으면 퍼센트 인코딩한다(`@` → `%40`).
3. 저장소 Settings > Secrets and variables > Actions에 `CHUNGYAK_DB_URL`로 등록하고 `chungyak-map`을 `main`에서 수동 실행한다.
   `Migrate trade store` 단계의 `migrate=ok`와 `Build projects.json` 단계의 `db=ok ... written=`을 확인한다. 첫 실행은 모두 새로 받고 다음 날부터 최근 달과 0건이던 달만 받는다.
   첫 실행에서 국토부 연결이 실패하면 쌓이는 달이 없으니(`refreshed=0`) 한 번 더 실행한다.
4. SQL Editor에서 아래로 읽기 전용 역할을 만든다. 주소는 2번 주소에서 사용자(`postgres` → `chungyak_ro`, 뒤의 `.프로젝트` 부분은 그대로)와 비밀번호만 바꿔
   `CHUNGYAK_DB_URL_RO`로 등록한다. PR 빌드는 이것만 받아 쓰기를 하지 않는다.

```sql
create role chungyak_ro login password '<비밀번호>';
alter role chungyak_ro set default_transaction_read_only = on;
grant usage on schema chungyak to chungyak_ro;
grant select on chungyak.fetch_ledger, chungyak.trades to chungyak_ro;
create policy chungyak_ro_read on chungyak.fetch_ledger for select to chungyak_ro using (true);
create policy chungyak_ro_read on chungyak.trades for select to chungyak_ro using (true);
```

두 번 실행하면 `already exists` 오류가 나는데, 이미 만들어졌다는 뜻이라 그대로 두면 된다.
정책이 없으면 RLS 때문에 오류 없이 0행만 보인다. 마이그레이션을 다시 돌려도 이 권한과 정책은 남는다. 표를 새로 더하면 그 표에도 `grant`와 `create policy`를 실행한다.
Project Settings의 Data API에서 `chungyak` 스키마를 노출하지 않는다.

## 서버 인증서 확인

서버 인증서가 Supabase 인증 기관에서 나왔고 호스트 이름이 맞을 때만 비밀번호를 보낸다. 아니면 `db=down kind=db_tls`로 DB를 끄고 API로 돈다.
인증 기관은 공개 자료라 저장소에 둔다(`src/store/supabase-ca-2021.crt`, `Supabase Root 2021 CA`, 2021-04-28~2031-04-26).

- 출처: Supabase 문서가 링크한 https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt. Supabase CLI 저장소(`supabase/cli`)에 든 것과 지문이 같다.
- SHA-256 지문: `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`
- 주소가 맞는데 `db_tls`가 나오면 Supabase가 인증 기관을 바꿨을 수 있다. 대시보드 Database Settings > SSL Configuration에서 인증서를 받아 이 파일을 바꾼다.
  접속하는 서버가 내준 인증서를 넣으면 안 된다.

## 프로젝트가 멈췄을 때

무료 프로젝트는 7일 동안 활동이 적으면 멈출 수 있다(일주일쯤 전에 메일이 온다). 지도가 하루 두 번 쓰지만 보장되지는 않는다.
멈추면 빌드는 `db=down`을 남기고 API로 계속된다. 풀러가 거절하면 바로, 답이 없으면 마이그레이션과 빌드에서 각각 15초쯤 기다린 뒤 넘어간다. 멈춘 DB 때문에 작업이 끝나지 않는 일은 없다. 대시보드에서 프로젝트를 골라 Resume project를 누르면 자료가 그대로 돌아온다.
되살릴 수 있는 기간이 있으니 오래 두지 않는다(https://supabase.com/docs/guides/platform/free-project-pausing). 기간이 지나도 새 프로젝트로 다시 켜면 되는 자료다.

## 끄기

Secret `CHUNGYAK_DB_URL`·`CHUNGYAK_DB_URL_RO`를 지우면 다음 실행부터 `db=off`다. 자료까지 지우려면 SQL Editor에서 `drop schema chungyak cascade;`를 실행한다(되돌릴 수 없지만 모두 다시 받을 수 있는 자료다).

## 용량 확인

무료 데이터베이스 500MB는 요금제의 사용량 한도이고, 넘으면 서비스가 제한될 수 있다. 읽기 전용 전환은 이와 달리 디스크 사용량(무료 2GB의 95%)을 따른다
(https://supabase.com/docs/guides/platform/database-size). 읽기 전용이 되면 로그에 `write_error=db_read_only`가 남고 저장만 멈춘다. 배치는 이 보호를 끄지 않는다.

거래 한 건은 색인까지 약 220바이트(PGlite에서 지어낸 9만 건으로 잰 값)라 45만 건이 약 100MB다.
달을 바꿔 쓸 때 지운 행의 자리는 autovacuum이 다시 쓰므로 실제 크기는 이보다 조금 클 수 있다.

```sql
select pg_size_pretty(pg_database_size(current_database())) as total,
  pg_size_pretty(pg_total_relation_size('chungyak.trades')) as trades,
  (select count(*) from chungyak.trades) as rows,
  (select count(*) from chungyak.fetch_ledger) as months;
```
