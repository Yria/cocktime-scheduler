-- ============================================================
-- 대기 포인트 **적립 중단** — 이미 모은 포인트·우선참여권은 그대로 쓸 수 있고, 새로 쌓이지만 않는다.
--
-- 요청(2026-11-30 운영자): "티켓사용을 위한 포인트 획득이 더이상 안되게 해. 이미 모은건 쓸 수 있고 획득만 막아줘"
--
-- 적립(kind='earn')은 두 경로뿐이고 둘 다 wait_points_credit 을 지난다.
--   · wait_points_settle_session (a) — 대기인 채로 끝난 회원 +1 (20260929010000)
--   · wait_points_settle_not_held (c) — 미진행 회차에서 신청을 유지한 회원 +1 (20260928000000)
-- 그래서 그 한 곳에서 'earn' 을 원장에 쓰지 않고 돌려보낸다. 0점 행도 남기지 않는다 —
-- 내 포인트 내역(WaitPointsSection)이 0점 적립 행을 '상한에 막힌 적립'으로 그대로 그리기 때문이다.
--
-- 바꾸지 않는 것(문면 그대로 '획득'만 막는다):
--   · 티켓 사용(spend) · 티켓 환원(refund) — 이미 모은 것을 쓰고 돌려받는 길.
--   · 감점(노쇼 · 당일 취소 −1)과 그 환원(reversal). reversal 로 7점에 닿으면 알림도 종전대로.
--   · 운영진 보정(wait_points_admin_adjust).
--   · 원장 kind CHECK — 'earn' 은 과거 행에 남아 있으므로 그대로 허용한다.
--
-- 되돌리기: 20260928000000 ② wait_points_credit 를 그대로 다시 적용하면 된다.
-- 기준판: 20260928000000 ② wait_points_credit. 'earn' 분기 외에는 글자 그대로.
-- ============================================================

create or replace function public.wait_points_credit(
	p_member         uuid,
	p_session        bigint,
	p_kind           text,
	p_delta          int,
	p_detail         jsonb,
	p_notify_session bigint
)
returns int
language plpgsql security definer set search_path = ''
as $$
declare
	v_prev int;
	v_bal  int;
	v_max  int := public.wait_point_max();
begin
	if p_kind not in ('earn', 'reversal') then
		raise exception 'wait_points_credit: unsupported kind %', p_kind;
	end if;

	-- 적립 중단(20261130000000) — 원장에 아무것도 쓰지 않고 현재 잔액만 돌려준다. 알림도 없다.
	if p_kind = 'earn' then
		return coalesce(
			(select b.balance from public.wait_point_balances b where b.member_id = p_member), 0);
	end if;

	v_prev := public.wait_points_recount(p_member);   -- 회원 행 잠금. write 안의 recount 는 같은 잠금을 다시 잡는다.
	v_bal  := public.wait_points_write(p_member, p_session, p_kind, p_delta, p_detail);

	-- 이번 가산으로 **막** 가득 찼을 때만. 이미 7점이었다면(capped 행 · 재발화 충돌) 보내지 않는다.
	if v_prev < v_max and v_bal >= v_max then
		insert into public.notifications(recipient_member_id, type, session_id, payload)
		values (p_member, 'wait_ticket_ready', p_notify_session,
			jsonb_build_object('balance', v_bal));
	end if;
	return v_bal;
end;
$$;
revoke execute on function public.wait_points_credit(uuid, bigint, text, int, jsonb, bigint)
	from public, anon, authenticated;

comment on function public.wait_points_credit(uuid, bigint, text, int, jsonb, bigint) is
	'대기 포인트 가산. reversal(감점 환원)만 원장에 쓴다 — earn(적립)은 20261130000000 부터 중단돼 아무것도 쓰지 않고 현재 잔액만 돌려준다.';

comment on function public.wait_points_settle_session(bigint) is
	'회차 종료 시 대기 포인트 정산. 회차 게이트 = 보드(session_players) 존재. 보드가 없으면 미진행 정산(20260928000000). 참여 판정 = wait_points_joined(20260929010000). 대기 적립(a)은 20261130000000 부터 중단(wait_points_credit 이 earn 을 무시) — 노쇼 차감(b)만 남는다.';

comment on function public.wait_points_settle_not_held(bigint) is
	'미진행 회차(보드 없음) 정산: 티켓 환원 · 당일취소 감점 환원(reversal). 신청 유지 회원 +1 은 20261130000000 부터 중단(wait_points_credit 이 earn 을 무시). 종료·취소·삭제 세 훅 공용이며 재실행 안전. (20260928000000)';
