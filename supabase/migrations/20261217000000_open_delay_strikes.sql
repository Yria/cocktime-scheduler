-- ============================================================
-- 늦은 취소·노쇼 → 일요일 18:00 공개 때 신청 1시간 지연(open delay).
--
-- 요청(2026-12-17 운영자): "5시 이후에 참여취소하거나 노쇼하는 사람들은 일요일 6시 참석 열릴때 다른 사람보다
--   늦게 누를 수 있게 해줘."
-- 운영자 확정 사양(재론 금지):
--   D1. **지연 60분** — 공개(일요일 18:00 KST) 뒤 [R, R+60분) 동안 대상자는 신청 버튼이 막히고 19:00 부터 열린다.
--   D2. **늦은 취소 = 회차 시작 1시간 전부터의 본인 취소**(시작 뒤·종료 뒤 취소 포함). 평일 18:00 회차면 17:00 부터.
--       정원 자리를 쥐고 있던 확정(confirmed)만 — 대기 취소, 그리고 그 시점 전부터 늦참 풀에 있던 행의 취소는
--       남의 자리를 막지 않았으므로 제외.
--       확정된 지 1시간 안의 취소는 제외(회계 dues_is_day_cancel_chargeable 의 유예와 같은 1시간 —
--       대기에서 막 승급된 사람이 바로 빼는 경우는 오조작·불가피로 본다).
--       ★ 확정 자리를 같은 시점 이후 **정원 외 늦참(late_pool)으로 옮기는 것**도 늦은 취소로 기록한다 —
--       set_late_minutes 의 confirmed → late_pool 은 자리를 반납하고 대기 1순위를 승급시키는, 취소와 같은
--       일이다. 이걸 빼 두면 "늦참으로 옮긴 뒤 취소/불참"으로 규칙 전체를 피해 갈 수 있다. 다만 그렇게 옮긴 뒤
--       **결국 실제로 와서 합류하면**(늦참·대기면 보드에 오름, 정시 복귀·재신청 확정이면 종료 때 보드에 남음 — 둘 다 wait_points_joined) 그 기록은 반영하지 않는다
--       (open_delay_strike_counts) — 취소도 노쇼도 아니었기 때문이다.
--   D3. **노쇼 = 확정인데 합류하지 않음** — 대기 포인트 노쇼 −1 과 **같은 술어**(wait_points_joined: 보드에 있고
--       콕 체크 회차면 콕 확인). 보드가 없는 회차([경기 시작] 안 누름)는 노쇼를 따지지 않는다.
--   D4. **적용 범위 = 대관비 부과 없는 장소의 회차만**(session_op_free). 기록도, 신청 막기도 이 범위 안에서만 한다.
--       주말(대관비) 회차는 공개 즉시 정상 신청. 요일 조건은 두지 않는다 — 장소 플래그 하나가 게이트다.
--   D5. **한 번만** — 공개 R 에 반영되는 것은 [R−7일, R) 에 생긴 유효 기록이다(늦은 취소=취소한 시각,
--       노쇼=회차 시작 시각 기준, 종료가 그 공개를 넘겨 처리되면 그 공개 시각 → 다음 공개). 누적·가중 없음.
--       같은 주에 여러 번이어도 1시간 한 번.
--   D6. **유효하지 않은 기록** — 운영진 면제(waived_at), 회차가 취소됨, 회차가 미진행 종료(closed 인데 보드 없음),
--       늦은 취소로 기록된 뒤 결국 실제 합류(D2 ★ — 늦참·대기 합류, 또는 확정 복귀 후 종료 때 보드에 남음).
--       미진행 회차의 당일취소 감점을 환원하는 대기 포인트(20260928000000)와 같은 취지다.
--
-- 구조:
--   · 기록 = 새 테이블 open_delay_strikes. 쓰기는 트리거 두 개뿐이다(cancel_attendance 등 기존 RPC 는 손대지 않는다).
--       - 늦은 취소: attendances confirmed → cancelled / late_pool AFTER 트리거.
--       - 노쇼: sessions → closed AFTER 트리거(trg_session_open_delay_on_close).
--     두 트리거 모두 본문 전체를 **예외 격리**한다 — 기록 실패가 취소나 회차 종료(나아가 sync 전 단계)를
--     막으면 안 된다(trg_session_wait_points_on_close 와 같은 규약).
--   · 막기 = join_session 가드(join_delayed). 카운터 FOR UPDATE(session_counter_sync) **전에** 거절한다.
--     창 밖에서는 시간 비교만으로 끝나고 테이블을 하나도 읽지 않는다 — 일요일 18:00 공개 정지 사고(2026-10-11)
--     이후 join_session 은 가볍게 유지해야 한다. 창 안에서도 회원별 인덱스 조회 한 번 수준이다.
--   · 시각은 전부 open_delay_now() 를 거친다(now() 직접 호출 금지) — 테스트가 이 함수 하나를 바꿔 시간을 고정한다.
--   · 화면용 상태 = open_delay_my_status() — 클라는 이 결과를 미러할 뿐 규칙을 따로 판정하지 않는다
--     (상수 미러: src/lib/schedule/openDelay.ts).
--   · 운영진 면제 = open_delay_waive(id, note) — UI 없음, SQL 로 쓴다(wait_points_admin_adjust 와 같은 운용).
--
-- 시행일: open_delay_effective_from() 이후의 취소·회차부터 기록한다. 소급 없음.
--
-- 배포 순서: **DB 먼저 → 프론트.** 프론트가 먼저 나가도 open_delay_my_status 가 404 를 낼 뿐 신청은 정상이어야
--   한다(클라는 상태 RPC 실패를 무시한다). DB 만 먼저 나가면 서버가 막고 화면은 일반 에러 문구를 보인다.
--   **둘 다 시행일(12-21 00:00) 며칠 전, 늦어도 12-19 까지** 내보낸다 — 앱에는 번들 갱신 장치가 없어(당겨서
--   새로고침은 데이터만 다시 받는다) 띄워 둔 PWA 가 옛 번들로 며칠을 간다. 옛 번들 회원은 취소 다이얼로그 경고
--   없이 기록되고, 거절 때도 일반 문구('신청에 실패했습니다')만 본다.
--   배포 뒤 확인: 로그인 회원으로 open_delay_my_status 200, `select proconfig from pg_proc where
--   proname='join_session'` 에 lock_timeout=2s 가 남아 있는지.
--   잠금: 테이블 FK·트리거 생성이 members·sessions·attendances 에 SHARE ROW EXCLUSIVE 를 잡고, **재적용**이면
--   DROP TRIGGER 가 attendances·sessions 에 ACCESS EXCLUSIVE 를 잡는다. 일요일 17:30~19:30 과 평일 회차
--   시간대를 피하고, 아래 lock_timeout 5s 로 막히면 깨끗이 실패하게 둔다(트랜잭션이라 반쯤 적용되지 않는다).
--
-- join_session 은 프로덕션 정의(20261012020000)와 글자 그대로 같고, 선언 한 줄과 가드 블록만 더했다.
--   SET lock_timeout '2s' 를 반드시 유지한다(CREATE OR REPLACE 는 SET 목록을 덮어쓴다).
--   시그니처·기본값도 그대로 — 오버로드가 생기면 PostgREST 가 후보를 못 골라 신청 전체가 죽는다.
--
-- 재적용 안전: create or replace / if not exists / drop … if exists 만 쓴다.
-- ============================================================
set local lock_timeout = '5s';

-- ------------------------------------------------------------
-- ① 기록 테이블
-- ------------------------------------------------------------
-- session_id 에 FK + CASCADE 를 건다(대기 포인트 원장과 반대). 원장은 잔액의 진실이라 회차가 지워져도 남아야
--   했지만, 이 기록은 '다음 공개 한 번'에만 쓰이는 일회성 사실이다. 회차가 하드 삭제됐다면 그 회차는
--   애초에 없던 것으로 본다(운영진 취소 회차를 무효로 보는 것과 같은 취지).
create table if not exists public.open_delay_strikes (
	id          bigserial primary key,
	member_id   uuid   not null references public.members(id) on delete cascade,
	session_id  bigint not null references public.sessions(id) on delete cascade,
	kind        text   not null check (kind in ('late_cancel', 'no_show')),
	event_at    timestamptz not null,
	session_at  timestamptz,
	created_at  timestamptz not null default now(),
	waived_at   timestamptz,
	waived_by   uuid references public.members(id) on delete set null,
	waive_note  text,
	-- ★ 재실행 면역: 회차당·회원당·종류당 1행. 회차를 closed → open → closed 로 되살려도,
	--   취소 → 재신청 → 취소를 반복해도 한 번이다(on conflict do nothing).
	constraint open_delay_strikes_once unique (member_id, session_id, kind)
);

comment on table public.open_delay_strikes is
	'늦은 취소·노쇼 기록 — 일요일 18:00 공개 때 대관비 없는 회차 신청을 60분 늦춘다. 공개 R 에는 event_at ∈ [R−7일, R) 이고 유효(open_delay_strike_counts)한 기록만 반영된다. 쓰기는 트리거·definer 함수뿐. (20261217000000)';
comment on column public.open_delay_strikes.event_at is
	'반영 주기를 가르는 시각. late_cancel = 취소(또는 늦참 전환)한 시각, no_show = 회차 시작 시각(노쇼가 일어난 시각) — 단 종료가 그 주기의 공개를 넘겨 처리되면 그 공개 시각(다음 공개에 한 번 반영).';
comment on column public.open_delay_strikes.waived_at is
	'운영진 면제 시각(open_delay_waive). null 이 아니면 어떤 공개에도 반영되지 않는다.';

-- 가드·상태 RPC 의 조회 경로: 회원 + 반영 주기(event_at 범위).
create index if not exists open_delay_strikes_member_event
	on public.open_delay_strikes (member_id, event_at);

alter table public.open_delay_strikes enable row level security;
drop policy if exists open_delay_strikes_select on public.open_delay_strikes;
create policy open_delay_strikes_select on public.open_delay_strikes
	for select to authenticated
	using (member_id = public.current_member_id() or public.is_admin());
-- INSERT/UPDATE/DELETE 정책 없음 → 모든 쓰기가 SECURITY DEFINER(트리거·open_delay_waive)를 지난다.
revoke all on table public.open_delay_strikes from anon, authenticated;
grant select on table public.open_delay_strikes to authenticated;
revoke all on sequence public.open_delay_strikes_id_seq from anon, authenticated;

-- Realtime publication 에서 배제한다 — 쿼터 초과 이력이 있어 새 테이블을 구독에 얹지 않는다
--   (wait_point_* 가 20260904000000 에서 같은 이유로 빠졌다. 그 do 블록을 그대로 복제).
do $$
begin
	if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and puballtables) then
		raise notice 'supabase_realtime is FOR ALL TABLES — open_delay_strikes 가 자동 구독됩니다. 쿼터 확인 필요.';
	else
		if exists (
			select 1 from pg_publication_tables
			where pubname = 'supabase_realtime' and schemaname = 'public'
				and tablename = 'open_delay_strikes'
		) then
			alter publication supabase_realtime drop table public.open_delay_strikes;
		end if;
	end if;
end $$;

-- ------------------------------------------------------------
-- ② 상수 — 클라 미러(src/lib/schedule/openDelay.ts)와 어긋나면 화면이 거짓말한다.
-- ------------------------------------------------------------
-- 현재 시각. open_delay 로직은 now() 대신 반드시 이걸 쓴다 — 테스트가 이 함수만 바꿔 시간을 고정한다.
create or replace function public.open_delay_now()
returns timestamptz
language sql stable set search_path = ''
as $$ select now() $$;

-- 공개 뒤 신청이 막히는 분(OPEN_DELAY_MINUTES).
create or replace function public.open_delay_minutes()
returns int
language sql immutable set search_path = ''
as $$ select 60 $$;

-- 늦은 취소가 시작되는 시점 = 회차 시작 이만큼 전(OPEN_DELAY_CANCEL_LEAD_MIN).
create or replace function public.open_delay_cancel_lead()
returns interval
language sql immutable set search_path = ''
as $$ select interval '1 hour' $$;

-- 시행일(OPEN_DELAY_EFFECTIVE_FROM). 공지를 먼저 보고 그다음 주 회차부터 기록한다 — 소급 없음.
create or replace function public.open_delay_effective_from()
returns timestamptz
language sql immutable set search_path = ''
as $$ select '2026-12-21 00:00:00+09'::timestamptz $$;

revoke execute on function public.open_delay_now() from public, anon, authenticated;
revoke execute on function public.open_delay_minutes() from public, anon, authenticated;
revoke execute on function public.open_delay_cancel_lead() from public, anon, authenticated;
revoke execute on function public.open_delay_effective_from() from public, anon, authenticated;

-- ------------------------------------------------------------
-- ③ 공개 시각 R — p_now 이하의 가장 최근 일요일 18:00 KST.
-- ------------------------------------------------------------
-- reveal_horizon_kst_date(20260703010000)와 같은 기준이다: KST 날짜 − 요일(dow) = 이번 주 일요일,
--   그 18:00 이 아직 오지 않았으면 7일 전 일요일. 한국은 DST 가 없어 +9h 고정 산술로 충분하다.
create or replace function public.open_delay_reveal_at(p_now timestamptz)
returns timestamptz
language sql immutable set search_path = ''
as $$
	select (case when k.local_ts >= k.sun_18 then k.sun_18 else k.sun_18 - interval '7 days' end)
		at time zone 'Asia/Seoul'
	from (
		select l.local_ts,
			(l.local_ts::date - extract(dow from l.local_ts)::int) + time '18:00' as sun_18
		from (select p_now at time zone 'Asia/Seoul' as local_ts) l
	) k;
$$;
revoke execute on function public.open_delay_reveal_at(timestamptz) from public, anon, authenticated;

-- 상태 RPC 가 내보내는 시각 표기 — 세션 TimeZone(UTC)과 무관하게 KST ISO 로 고정한다.
--   클라는 Date.parse 로 읽는다. 초 단위면 충분하다(분 단위 문구에만 쓰인다).
create or replace function public.open_delay_iso(p_at timestamptz)
returns text
language sql stable set search_path = ''
as $$
	select to_char(p_at at time zone 'Asia/Seoul', 'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00';
$$;
revoke execute on function public.open_delay_iso(timestamptz) from public, anon, authenticated;

-- ------------------------------------------------------------
-- ④ 유효성 술어 — 가드(open_delay_until)와 상태 RPC 가 **같은 함수**를 쓴다.
-- ------------------------------------------------------------
-- 무효: 운영진 면제 · 회차 취소(운영진 사정) · 미진행 종료(closed 인데 보드 없음 — [경기 시작]을 안 눌렀다)
--   · 늦은 취소로 기록됐지만 결국 실제 합류했다(D2 ★ — 아래 not (...) 절).
--   열리지 않은 회차에서는 늦은 취소가 누구의 자리도 막지 않았다. 판정은 '지금' 회차 상태로 하므로
--   기록 뒤에 회차가 취소돼도 다음 공개 전에 자동으로 빠진다.
--   합류 예외를 late_pool 행으로만 좁히는 이유: [경기 시작]은 확정자 전원을 보드에 올리므로(콕 체크가 없는
--   회차면) 확정 행의 '보드에 있음'은 왔다는 뜻이 아니다. 늦참 행은 시작 때 올라가지 않고 도착해야 올라간다.
--   그래서 늦참으로 옮겼다가 정시로 되돌린(confirmed) 사람·취소한 사람은 이 예외를 받지 않는다.
create or replace function public.open_delay_strike_counts(p_strike public.open_delay_strikes)
returns boolean
language sql stable security definer set search_path = ''
as $$
	select p_strike.waived_at is null
		and exists (
			select 1 from public.sessions s
			where s.id = p_strike.session_id
				and s.status <> 'cancelled'
				and (s.status <> 'closed'
					or exists (select 1 from public.session_players sp where sp.session_id = s.id)))
		-- 늦은 취소로 잡혔어도 **결국 와서 참여했으면** 반영하지 않는다(공지 "늦게라도 실제로 와서 참여하면 빠져요").
		--   · 늦참·대기 행은 [경기 시작] 때 보드에 시드되지 않는다 → 보드(+콕)에 있으면 현장에서 합류한 것 = 왔다.
		--   · 확정 행(정시 복귀·재신청)은 시작 때 **전원 시드**되므로 진행 중엔 보드가 '왔다'를 증명하지 못한다.
		--     종료(closed) 뒤 보드에 남아 있어야 왔다 — 노쇼 판정(wait_points_joined @close)과 같은 기준.
		--   · 취소 행은 면제하지 않는다.
		and not (
			p_strike.kind = 'late_cancel'
			and exists (
				select 1 from public.attendances a
				join public.sessions s on s.id = a.session_id
				where a.session_id = p_strike.session_id
					and a.member_id = p_strike.member_id
					and (a.status in ('late_pool', 'waitlisted')
						or (a.status = 'confirmed' and s.status = 'closed')))
			and public.wait_points_joined(p_strike.session_id, p_strike.member_id));
$$;
revoke execute on function public.open_delay_strike_counts(public.open_delay_strikes)
	from public, anon, authenticated;

-- 공개 R 로 열린 '지연 대상 회차'인가 — 정기 회차 · 대관비 없음 · KST 날짜 ∈ (R 의 일요일, +7일] · 취소 아님.
--   R 의 일요일 당일 회차는 이번 공개 전에 이미 열려 있었으므로 대상이 아니다.
--   수동 추가한 일회성 회차(recurring_schedule_id is null)는 sync E단계가 **만든 즉시** 열므로 이번 공개와
--   무관하다 — 며칠 전부터 신청을 받던 회차를 18:00~19:00 에만 잠그면 '공개 때 늦게'가 아니라 그냥 막는 것이다.
create or replace function public.open_delay_session_in_scope(p_session_id bigint, p_reveal_at timestamptz)
returns boolean
language sql stable security definer set search_path = ''
as $$
	select coalesce((
			select s.status <> 'cancelled'
				and s.recurring_schedule_id is not null
				and (s.scheduled_at at time zone 'Asia/Seoul')::date
					between (p_reveal_at at time zone 'Asia/Seoul')::date + 1
						and (p_reveal_at at time zone 'Asia/Seoul')::date + 7
			from public.sessions s where s.id = p_session_id),
		false)
		and public.session_op_free(p_session_id);
$$;
revoke execute on function public.open_delay_session_in_scope(bigint, timestamptz)
	from public, anon, authenticated;

-- 기간 [p_from, p_to) 의 유효 기록을 화면용 배열로(없으면 null). 상태 RPC 전용.
create or replace function public.open_delay_strike_list(p_member uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language sql stable security definer set search_path = ''
as $$
	select jsonb_agg(jsonb_build_object(
			'kind',       k.kind,
			'session_id', k.session_id,
			'session_at', public.open_delay_iso(k.session_at),
			'event_at',   public.open_delay_iso(k.event_at))
		order by k.event_at, k.id)
	from public.open_delay_strikes k
	where k.member_id = p_member
		and k.event_at >= p_from and k.event_at < p_to
		and public.open_delay_strike_counts(k);
$$;
revoke execute on function public.open_delay_strike_list(uuid, timestamptz, timestamptz)
	from public, anon, authenticated;

-- ------------------------------------------------------------
-- ⑤ 지금 이 회원이 이 회차 신청을 기다려야 하나 — 해제 시각(R+60분), 아니면 null.
-- ------------------------------------------------------------
-- join_session 이 일요일 18:00 경합 한가운데서 부른다. 그래서 **시간 비교가 먼저**고, 창 밖(주 168시간 중
--   167시간)에는 어떤 테이블도 읽지 않고 돌아간다. 창 안에서도 대부분의 회원은 기록이 없으므로
--   (member_id, event_at) 인덱스 조회 한 번으로 끝난다 — 회차 범위 판정은 기록이 있을 때만 한다.
create or replace function public.open_delay_until(p_member uuid, p_session_id bigint)
returns timestamptz
language plpgsql stable security definer set search_path = ''
as $$
declare
	v_now   timestamptz := public.open_delay_now();
	v_r     timestamptz := public.open_delay_reveal_at(v_now);
	v_until timestamptz := v_r + make_interval(mins => public.open_delay_minutes());
begin
	if v_now is null or v_now >= v_until then
		return null;
	end if;

	if not exists (
		select 1 from public.open_delay_strikes k
		where k.member_id = p_member
			and k.event_at >= v_r - interval '7 days'
			and k.event_at < v_r
			and public.open_delay_strike_counts(k)
	) then
		return null;
	end if;

	if not public.open_delay_session_in_scope(p_session_id, v_r) then
		return null;
	end if;

	return v_until;
end;
$$;
revoke execute on function public.open_delay_until(uuid, bigint) from public, anon, authenticated;

-- ------------------------------------------------------------
-- ⑥ 늦은 취소 기록 — attendances confirmed → cancelled / late_pool.
-- ------------------------------------------------------------
-- cancel_attendance 를 다시 정의하지 않고 트리거로 붙인다 — 취소 RPC 는 회계·티켓·승격이 얽힌 함수라
--   재정의할 때마다 최신본을 옮겨 적다 놓치는 위험이 크다.
-- **본인 취소만**: current_member_id() = 행의 회원. 운영진이 admin_cancel_attendance 로 뺀 건(호출자 ≠ 회원),
--   sync·cron 경로(호출자 없음 → null), 게스트 행(member_id 가 게스트라 호출자와 다르다)은 자동으로 빠진다.
-- confirmed → late_pool(set_late_minutes, 본인만 부른다)도 같은 본문으로 기록한다(D2 ★). set_late_minutes 는
--   NEW.confirmed_at 만 비우므로 OLD.confirmed_at 이 원래 확정 시각이라 1시간 유예도 그대로 적용된다.
--   늦참으로 먼저 옮긴 뒤의 late_pool → cancelled 는 WHEN 에서 걸러진다 — 옮길 때 이미 판정을 끝냈다
--   (컷오프 전에 옮겼으면 그때는 남의 자리를 막지 않았다).
-- 대기 취소는 트리거 WHEN 에서 걸러진다(정원 자리를 쥐고 있지 않았다).
create or replace function public.trg_attendance_open_delay_on_cancel()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
	v_now   timestamptz;
	v_sched timestamptz;
begin
	begin
		v_now := public.open_delay_now();
		select s.scheduled_at into v_sched from public.sessions s where s.id = new.session_id;

		if v_now >= public.open_delay_effective_from()
			and new.invited_by is null
			and public.current_member_id() = new.member_id
			-- 확정 유예: 마지막으로 자리를 잡은 뒤 1시간이 지나야 한다(dues_is_day_cancel_chargeable 과 같은 기준).
			and old.confirmed_at is not null
			and v_now - old.confirmed_at >= interval '1 hour'
			and v_sched is not null
			and v_now >= v_sched - public.open_delay_cancel_lead()
			and public.session_op_free(new.session_id)
			and exists (
				select 1 from public.members m where m.id = new.member_id and not m.is_guest)
		then
			insert into public.open_delay_strikes (member_id, session_id, kind, event_at, session_at)
			values (new.member_id, new.session_id, 'late_cancel', v_now, v_sched)
			on conflict (member_id, session_id, kind) do nothing;
		end if;
	exception when others then
		raise warning 'open_delay late_cancel record failed for session % member %: %',
			new.session_id, new.member_id, sqlerrm;
	end;
	return null;
end;
$$;
revoke execute on function public.trg_attendance_open_delay_on_cancel() from public, anon, authenticated;

drop trigger if exists trg_attendance_open_delay_on_cancel on public.attendances;
create trigger trg_attendance_open_delay_on_cancel
	after update of status on public.attendances
	for each row
	when (old.status = 'confirmed' and new.status in ('cancelled', 'late_pool'))
	execute function public.trg_attendance_open_delay_on_cancel();

-- ------------------------------------------------------------
-- ⑦ 노쇼 기록 — 회차 종료(sessions → closed).
-- ------------------------------------------------------------
-- 대상 술어는 wait_points_settle_session (b) 노쇼(20260929010000)와 글자 그대로 같다 — 포인트 −1 을 받은
--   사람과 신청 지연을 받는 사람이 어긋나면 회원에게 설명할 수 없다.
-- 회차 게이트도 같다: 보드가 없으면(미진행) 노쇼를 따지지 않는다.
-- 노쇼가 기록되는 때 = **진행된(보드 있는) 회차가 closed 로 바뀔 때**뿐이다: 운영진 종료, 다음 회차
--   [경기 시작]의 단일 active 정리, 운영진이 목록을 열 때 ends_at+1h 지난 active 자동 종료.
--   sync A단계는 draft/open(시작 안 한 회차)만 닫으므로 보드가 없어 여기서 아무것도 기록하지 않는다.
-- event_at = greatest(회차 시작, 지금 이하 가장 최근 공개 R). 보통(같은 날 밤 종료)은 회차 시작 시각이라
--   노쇼가 '일어난' 주기에 반영된다. 종료가 그 주기의 공개(일요일 18:00)를 넘겨 처리되면 회차 시작 시각은
--   이미 지나간 창에 속해 어느 공개에도 반영되지 않는다(대기 포인트 −1 만 남고 조용히 사라진다). 그래서 그때는
--   R 로 당겨 **다음 공개 한 번**에 반영한다. session_at 은 그대로 회차 시각(사유 문구의 날짜).
-- 이름이 trg_session_o* 라 알파벳순으로 court → open_delay → wait_points 순서로 돈다. 읽기만 하므로 순서 무관.
-- **본문 전체를 예외 격리한다** — 기록 실패가 회차 종료(나아가 sync 전 단계)를 죽이면 안 된다.
create or replace function public.trg_session_open_delay_on_close()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
	begin
		if new.scheduled_at is not null
			and new.scheduled_at >= public.open_delay_effective_from()
			and public.session_op_free(new.id)
			and exists (select 1 from public.session_players sp where sp.session_id = new.id)
		then
			insert into public.open_delay_strikes (member_id, session_id, kind, event_at, session_at)
			select a.member_id, new.id, 'no_show',
				greatest(new.scheduled_at, public.open_delay_reveal_at(public.open_delay_now())),
				new.scheduled_at
			from public.attendances a
			join public.members m on m.id = a.member_id
			where a.session_id = new.id
				and a.status = 'confirmed'
				and a.invited_by is null
				and not m.is_guest
				and m.is_active
				and not public.wait_points_joined(new.id, a.member_id)
			order by a.member_id
			on conflict (member_id, session_id, kind) do nothing;
		end if;
	exception when others then
		raise warning 'open_delay no_show record failed for session %: %', new.id, sqlerrm;
	end;
	return null;
end;
$$;
revoke execute on function public.trg_session_open_delay_on_close() from public, anon, authenticated;

drop trigger if exists trg_session_open_delay_on_close on public.sessions;
create trigger trg_session_open_delay_on_close
	after update of status on public.sessions
	for each row
	when (new.status = 'closed' and old.status is distinct from 'closed')
	execute function public.trg_session_open_delay_on_close();

-- ------------------------------------------------------------
-- ⑧ join_session — 프로덕션 정의(20261012020000) + 선언 한 줄 + 가드 블록.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_session(p_session_id bigint, p_use_ticket boolean DEFAULT false)
 RETURNS attendances
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare
	v_member       uuid := public.current_member_id();
	v_capacity     int;
	v_status       text;
	v_ends_at      timestamptz;
	v_count        int;
	v_ocount       int;
	v_existing     public.attendances%rowtype;
	v_result       public.attendances%rowtype;
	v_new          text;
	v_pos          bigint;
	v_has_existing boolean;
	v_exempt       boolean := false;
	v_reason       text;
	v_delay_until  timestamptz;  -- 늦은 취소·노쇼 지연 해제 시각(20261217000000)
begin
	if v_member is null then raise exception 'not authenticated'; end if;
	-- 비활성 회원은 신청할 수 없다. 게이트가 없던 동안, 정지된 사람이(또는 본인 탈퇴 후 다시 로그인한
	--   사람이) 신청하면 attendances 에는 남는데 명단·편성(fetchMembers 가 is_active 로 걸러냄)에는
	--   안 나오는 유령 행이 됐다 — 20260819030000 이 게스트 쪽에서 지적한 "신청은 됐는데 보드에 없는"
	--   상태와 같은 종류다. 게스트는 add_guest_attendance 를 쓰고 그쪽은 이미 is_active 를 본다.
	--   (20260821020000 에서 들어온 게이트 — join_session 재정의 시 반드시 함께 옮긴다.)
	if not exists (select 1 from public.members where id = v_member and is_active) then
		raise exception 'member inactive';
	end if;

	select capacity, status, ends_at
		into v_capacity, v_status, v_ends_at
	from public.sessions where id = p_session_id for share;
	if not found then raise exception 'session not found'; end if;
	if v_status not in ('open', 'active') then raise exception 'session not open'; end if;
	if v_ends_at is not null and v_ends_at <= now() then
		raise exception 'session ended';
	end if;

	-- ── 늦은 취소·노쇼 → 공개 직후 신청 지연(20261217000000) ──
	--   일요일 18:00 공개 뒤 60분 동안, 직전 주기에 유효한 늦은 취소·노쇼 기록이 있는 회원은 이번 공개로 열린
	--   대관비 없는 회차를 신청할 수 없다. 티켓·신규·운영진 프리패스 분기보다 앞이다 — 누르는 것 자체를 막는
	--   규칙이라 어떤 자리로도 들어갈 수 없다. 카운터 FOR UPDATE(session_counter_sync) **전에** 거절해 공개
	--   순간의 잠금 줄을 늘리지 않는다. 창 밖에서는 open_delay_until 이 시간 비교만 하고 테이블을 읽지 않는다.
	--   detail = 해제 시각(KST ISO) — 화면이 "19:00부터" 문구를 만든다.
	v_delay_until := public.open_delay_until(v_member, p_session_id);
	if v_delay_until is not null then
		raise exception 'join_delayed' using detail = public.open_delay_iso(v_delay_until);
	end if;
	-- ── /늦은 취소·노쇼 ──

	v_count := public.session_counter_sync(p_session_id);

	select * into v_existing from public.attendances
	where session_id = p_session_id and member_id = v_member for update;
	v_has_existing := found;

	if v_has_existing and v_existing.status in ('confirmed','waitlisted') then
		raise exception 'already joined';
	end if;

	if v_capacity is null or v_count < v_capacity then
		-- 정원 여유 → 확정(회원/운영진 공통). 여기서는 티켓을 쓰지 않는다 —
		--   p_use_ticket=true 로 와도 공짜로 들어갈 수 있으면 소모하지 않는다(분기 순서가 곧 정책이다).
		v_new := 'confirmed';
		update public.session_counters set confirmed_count = v_count + 1
			where session_id = p_session_id;
	else
		-- 만석 — 예외 세 갈래를 **순서대로** 본다.
		if public.session_op_free(p_session_id) then
			-- 부과없음 일정의 두 프리패스(각자 별도 상한). 종전 그대로.
			select count(*) into v_ocount from public.attendances
			where session_id = p_session_id and status = 'confirmed' and public.is_operator(member_id);

			if public.is_operator(v_member) and v_ocount < public.operator_freepass_limit(v_capacity) then
				-- ① 운영진 프리패스 — 종전대로 **정원 카운트에 든다**(초과분이 카운터에 남는다).
				v_new := 'confirmed';
				update public.session_counters set confirmed_count = v_count + 1
					where session_id = p_session_id;
			elsif public.session_newbie_grace(p_session_id, v_member)
				and public.newbie_freepass_used(p_session_id) < public.newbie_freepass_limit() then
				-- ② 신규회원 2주 프리패스 — **정원 외 자리**. 카운터를 올리지 않는다.
				v_new := 'confirmed';
				v_exempt := true;
				v_reason := 'newbie';
			end if;
		end if;

		-- ③ 우선참여권(티켓) — **session_op_free 게이트 밖**이다(C5: 모든 일정).
		--    ①② 뒤에 오므로 공짜로 들어갈 수 있는 사람은 티켓을 절대 소모하지 않는다.
		--    상한·잔액 검사는 session_counters FOR UPDATE(session_counter_sync) 안쪽이라
		--    같은 회차의 동시 신청이 직렬화된다 — 게스트 상한과 같은 규약(20260712010000:15-22).
		if v_new is null and p_use_ticket then
			if public.wait_ticket_session_used(p_session_id) >= public.wait_ticket_session_cap() then
				raise exception 'ticket_session_cap';
			end if;
			if public.wait_points_recount(v_member) < public.wait_ticket_cost() then
				raise exception 'ticket_insufficient';
			end if;
			v_new := 'confirmed';
			v_exempt := true;
			v_reason := 'ticket';
			perform public.wait_points_write(
				v_member, p_session_id, 'spend', -public.wait_ticket_cost(),
				jsonb_build_object('reason', 'join'));
			-- 실패는 전부 **예외**다 → 트랜잭션이 통째로 롤백되므로
			--   "차감됐는데 자리를 못 받은" 상태는 구조적으로 존재할 수 없다.
		end if;

		if v_new is null then v_new := 'waitlisted'; end if;
	end if;

	v_pos := nextval('public.attendance_position_seq');

	if v_has_existing then
		update public.attendances set
			status = v_new, position = v_pos, requested_at = now(),
			confirmed_at = case when v_new = 'confirmed' then now() else null end,
			capacity_exempt = v_exempt,   -- 재신청이면 지난 자리의 성격을 물려받지 않게 항상 덮어쓴다
			exempt_reason = v_reason,     -- capacity_exempt 와 항상 쌍으로
			cancelled_at = null, updated_at = now()
		where session_id = p_session_id and member_id = v_member
		returning * into v_result;
	else
		insert into public.attendances(
			session_id, member_id, status, position, confirmed_at, capacity_exempt, exempt_reason)
		values (p_session_id, v_member, v_new, v_pos,
			case when v_new = 'confirmed' then now() else null end, v_exempt, v_reason)
		returning * into v_result;
	end if;

	if v_status = 'active' and v_new = 'confirmed' then
		insert into public.session_players
			(session_id, player_id, member_id, name, gender, skills, status, wait_since)
		select
			p_session_id, m.id::text, m.id, m.name, m.gender,
			case when m.skills ? 'grade' then m.skills else jsonb_build_object('grade', 5) end,
			'waiting', now()
		from public.members m
		where m.id = v_member
		on conflict (session_id, player_id) do nothing;
	end if;

	return v_result;
end;
$function$;

-- 권한은 종전과 같다(authenticated 만). CREATE OR REPLACE 는 ACL 을 보존하지만 재확인 겸 명시한다.
revoke execute on function public.join_session(bigint, boolean) from public, anon;
grant execute on function public.join_session(bigint, boolean) to authenticated;

-- ------------------------------------------------------------
-- ⑨ 내 상태 RPC (authenticated) — 화면은 이 결과만 미러한다.
-- ------------------------------------------------------------
-- current: 지금이 [R, R+60분) 이고 공개 R 에 반영되는 유효 기록이 있을 때 — 지금 막혀 있는 회차 id 목록 포함.
-- next   : 다음 공개(R+7일)에 반영될 유효 기록이 이미 있을 때(event_at ∈ [R, R+7일)).
-- 규칙 상수도 함께 준다 — 클라가 하드코딩한 미러와 어긋나는지 확인할 수 있게(wait_points_my_status 와 같은 방식).
-- 시각은 모두 KST ISO 문자열(open_delay_iso).
create or replace function public.open_delay_my_status()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
	v_member  uuid := public.current_member_id();
	v_now     timestamptz := public.open_delay_now();
	v_delay   interval := make_interval(mins => public.open_delay_minutes());
	v_r       timestamptz;
	v_strikes jsonb;
	v_current jsonb;
	v_next    jsonb;
begin
	if v_member is null then raise exception 'not authenticated'; end if;
	v_r := public.open_delay_reveal_at(v_now);

	if v_now < v_r + v_delay then
		v_strikes := public.open_delay_strike_list(v_member, v_r - interval '7 days', v_r);
		if v_strikes is not null then
			v_current := jsonb_build_object(
				'reveal_at',   public.open_delay_iso(v_r),
				'until',       public.open_delay_iso(v_r + v_delay),
				-- 거친 범위(R, R+8일)로 먼저 자르고 정확한 판정은 가드와 같은 술어에 맡긴다.
				'session_ids', coalesce((
					select jsonb_agg(s.id order by s.scheduled_at, s.id)
					from public.sessions s
					where s.scheduled_at > v_r
						and s.scheduled_at < v_r + interval '8 days'
						and public.open_delay_session_in_scope(s.id, v_r)
				), '[]'::jsonb),
				'strikes',     v_strikes);
		end if;
	end if;

	v_strikes := public.open_delay_strike_list(v_member, v_r, v_r + interval '7 days');
	if v_strikes is not null then
		v_next := jsonb_build_object(
			'reveal_at', public.open_delay_iso(v_r + interval '7 days'),
			'until',     public.open_delay_iso(v_r + interval '7 days' + v_delay),
			'strikes',   v_strikes);
	end if;

	return jsonb_build_object(
		'delay_minutes',       public.open_delay_minutes(),
		'cancel_lead_minutes', (extract(epoch from public.open_delay_cancel_lead()) / 60)::int,
		'effective_from',      public.open_delay_iso(public.open_delay_effective_from()),
		'current',             v_current,
		'next',                v_next);
end;
$$;
revoke execute on function public.open_delay_my_status() from public, anon;
grant execute on function public.open_delay_my_status() to authenticated;

-- ------------------------------------------------------------
-- ⑩ 운영진 면제 — 오판정(노쇼 오탐 등)을 빼는 유일한 통로. UI 없음, SQL 로 쓴다.
-- ------------------------------------------------------------
-- 행을 지우지 않고 면제 표시만 남긴다 — 누가 왜 뺐는지가 남아야 같은 일이 또 생겼을 때 판단할 수 있다.
create or replace function public.open_delay_waive(p_strike_id bigint, p_note text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
	if not public.is_admin() then raise exception 'forbidden'; end if;
	update public.open_delay_strikes
	set waived_at = public.open_delay_now(),
		waived_by = public.current_member_id(),
		waive_note = p_note
	where id = p_strike_id;
	if not found then raise exception 'strike not found'; end if;
end;
$$;
revoke execute on function public.open_delay_waive(bigint, text) from public, anon;
grant execute on function public.open_delay_waive(bigint, text) to authenticated;
