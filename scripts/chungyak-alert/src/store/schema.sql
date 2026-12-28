-- 청약 배치 전용 스키마(docs/DB.md). src/store/migrate.js가 main 실행마다 통째로 한 번에 실행한다.
-- 더하기만 한다(열 추가는 alter table ... add column if not exists로 아래에 덧붙인다). 여러 번 실행해도 결과가 같아야 한다.
-- 한 번에 보낸 여러 문장은 하나의 트랜잭션이라 중간에 실패하면 모두 되돌아간다.

select set_config('lock_timeout', '5s', true);
-- 두 실행이 동시에 마이그레이션하지 않게 한다(끝나면 저절로 풀림)
select pg_advisory_xact_lock(hashtextextended('chungyak:migrate', 0));

create schema if not exists chungyak;

-- 무엇을 언제 받았나. scope는 '시군구코드-YYYYMM'. fetched_at이 비면 아직 한 번도 성공하지 못한 달이다.
create table if not exists chungyak.fetch_ledger (
  kind text not null,
  scope text not null,
  fetched_at timestamptz,
  row_count integer not null default 0,
  parser_version integer,
  last_attempt_at timestamptz,
  last_error text,
  -- 0건 응답을 서로 다른 날 몇 번 이어서 받았나, 마지막으로 받은 KST 날짜(YYYY-MM-DD)
  empty_days integer,
  empty_on text,
  primary key (kind, scope)
);

-- 해석한 거래. seq는 응답 안의 순서, 숫자는 JS 숫자와 똑같이 되살아나는 double precision.
-- 거래 고유 번호가 없어 기본키는 생성 번호다. 새 kind(전월세 등)는 필요한 열만 null 허용으로 더한다.
create table if not exists chungyak.trades (
  id bigint generated always as identity primary key,
  kind text not null,
  lawd_code text not null,
  deal_ym text not null,
  seq integer not null,
  apt_name text,
  umd text,
  build_year double precision,
  amount double precision,
  area double precision,
  floor double precision,
  dealing_gbn text,
  deal_date text,
  jibun text,
  apt_seq text,
  land_lease boolean,
  ownership text,
  ipju boolean
);
create index if not exists trades_scope_idx on chungyak.trades (kind, lawd_code, deal_ym);

-- 한 달을 통째로 바꾼다(지우고, 넣고, 장부 기록). 한 번 호출이 한 트랜잭션이고, 왕복 한 번이라 해외 러너에서도 빠르다.
-- 결과: saved | busy(다른 실행이 같은 달을 쓰는 중) | newer(더 나중에 받은 값이 이미 있음)
create or replace function chungyak.save_month(
  p_kind text, p_lawd_code text, p_deal_ym text, p_rows text, p_parser_version integer,
  p_fetched_ms double precision, p_empty_days integer, p_empty_on text
) returns text
language plpgsql
set search_path = ''
as $$
declare
  v_scope text := p_lawd_code || '-' || p_deal_ym;
  v_fetched timestamptz := to_timestamp(p_fetched_ms / 1000);
  v_count integer;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('chungyak:' || p_kind || ':' || v_scope, 0)) then
    return 'busy';
  end if;
  if exists (
    select 1 from chungyak.fetch_ledger l where l.kind = p_kind and l.scope = v_scope and l.fetched_at >= v_fetched
  ) then
    return 'newer';
  end if;

  delete from chungyak.trades t where t.kind = p_kind and t.lawd_code = p_lawd_code and t.deal_ym = p_deal_ym;
  insert into chungyak.trades (
    kind, lawd_code, deal_ym, seq, apt_name, umd, build_year, amount, area, floor,
    dealing_gbn, deal_date, jibun, apt_seq, land_lease, ownership, ipju
  )
  select p_kind, p_lawd_code, p_deal_ym, r.seq, r.apt_name, r.umd, r.build_year, r.amount, r.area, r.floor,
    r.dealing_gbn, r.deal_date, r.jibun, r.apt_seq, r.land_lease, r.ownership, r.ipju
  from json_to_recordset(p_rows::json) as r(
    seq integer, apt_name text, umd text, build_year double precision, amount double precision, area double precision,
    floor double precision, dealing_gbn text, deal_date text, jibun text, apt_seq text, land_lease boolean,
    ownership text, ipju boolean
  )
  order by r.seq;
  get diagnostics v_count = row_count;

  insert into chungyak.fetch_ledger as l (
    kind, scope, fetched_at, row_count, parser_version, last_attempt_at, last_error, empty_days, empty_on
  ) values (p_kind, v_scope, v_fetched, v_count, p_parser_version, v_fetched, null, p_empty_days, p_empty_on)
  on conflict (kind, scope) do update set
    fetched_at = excluded.fetched_at, row_count = excluded.row_count, parser_version = excluded.parser_version,
    last_attempt_at = excluded.last_attempt_at, last_error = null,
    empty_days = excluded.empty_days, empty_on = excluded.empty_on;
  return 'saved';
end
$$;

-- 서버(소유자)와 docs/DB.md의 읽기 전용 역할만 쓴다. RLS를 켜고 여기서는 정책을 두지 않아 다른 역할에는 한 행도 보이지 않는다.
-- 읽기 전용 역할의 정책은 역할과 함께 손으로 만든다. 이 파일은 정책과 그 역할의 권한을 지우지 않는다.
alter table chungyak.fetch_ledger enable row level security;
alter table chungyak.trades enable row level security;
revoke all on schema chungyak from public;
revoke all on all tables in schema chungyak from public;
revoke all on all sequences in schema chungyak from public;
revoke all on all functions in schema chungyak from public;
-- anon·authenticated는 Supabase에만 있는 역할이라 있을 때만 회수한다
do $$
declare
  v_role text;
begin
  for v_role in select rolname from pg_catalog.pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke all on schema chungyak from %I', v_role);
    execute format('revoke all on all tables in schema chungyak from %I', v_role);
    execute format('revoke all on all sequences in schema chungyak from %I', v_role);
    execute format('revoke all on all functions in schema chungyak from %I', v_role);
  end loop;
end
$$;
