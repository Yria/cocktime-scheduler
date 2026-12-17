-- ============================================================
-- 늦은 취소·노쇼 지연(20261217000000) 범위 정정 — **신청 지연은 모든 회차**에 건다.
--
-- 요청(2026-12-18 운영자): "페널티는 무조건 한시간 미루는거야. 다만 그 페널티가 생기는 일정이
--   대관비 없는 평일일정이고."
--
-- 20261217000000 의 D4("기록도, 신청 막기도 대관비 없는 회차 안에서만")를 둘로 가른다.
--   · 기록(스트라이크가 생기는 곳) = 그대로 **대관비 없는 회차만**(session_op_free). 두 트리거
--     trg_attendance_open_delay_on_cancel · trg_session_open_delay_on_close 는 손대지 않는다.
--   · 신청 지연(페널티가 걸리는 곳) = **이번 공개로 열린 모든 정기 회차** — 대관비 회차(주말)도 19:00 부터.
--     open_delay_session_in_scope 에서 session_op_free 조건만 뺀다. 이 함수 하나가 join_session 가드
--     (open_delay_until)와 상태 RPC(open_delay_my_status 의 session_ids) 양쪽의 판정이라 여기만 바꾸면 된다
--     (둘 다 이름으로 부르는 late binding 이라 재정의가 바로 반영된다).
--   · 정기 회차만(일회성 제외)·(R일, R일+7] · 취소 아님은 그대로 — 일회성 회차는 만든 즉시 열려 공개와 무관하다.
--
-- 부하: 가드의 창 밖 빠른 경로(테이블 0회)는 그대로다. 창 [R, R+60분) 안에서 기록 있는 회원이 대관비 회차를
--   누를 때 장소 조회가 빠지고 기록 조회가 붙는 정도 — 일요일 18:00 정지 사고(2026-10-11, PostgREST 풀 고갈)와 무관한 크기.
--
-- 클라 미러: src/lib/schedule/openDelay.ts isDelayedSession(장소 조건 제거) · 화면 문구 · 공지 md 를 같은 커밋에서.
-- 재적용 안전: create or replace · comment 만 쓴다.
-- ============================================================
set local lock_timeout = '5s';

-- 공개 R 로 열린 '지연 대상 회차'인가 — 정기 회차 · KST 날짜 ∈ (R 의 일요일, +7일] · 취소 아님. 장소(대관비)는 보지 않는다.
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
		false);
$$;
revoke execute on function public.open_delay_session_in_scope(bigint, timestamptz)
	from public, anon, authenticated;

comment on table public.open_delay_strikes is
	'늦은 취소·노쇼 기록 — 대관비 없는 회차에서만 생기고, 일요일 18:00 공개 때 그 주에 열린 모든 정기 회차 신청을 60분 늦춘다. 공개 R 에는 event_at ∈ [R−7일, R) 이고 유효(open_delay_strike_counts)한 기록만 반영된다. 쓰기는 트리거·definer 함수뿐. (20261217000000, 범위 20261218000000)';
