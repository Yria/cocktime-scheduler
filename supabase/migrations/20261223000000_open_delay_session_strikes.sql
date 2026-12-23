-- ============================================================
-- 늦은 취소·노쇼 지연(20261217000000) — 운영진이 회차별 기록을 보고 면제하는 화면용 조회 RPC.
--
-- 요청(2026-12-23 운영자): "지난 일정보는 화면에 패널티 인원 목록 보여주고, 취소할수 있는 ui 넣어줘"
--   → 일정 관리 달력의 회차 시트에 그 회차에서 생긴 기록 목록 + [면제] 버튼.
--
-- 왜 테이블 직접 select 가 아닌가: RLS 상 운영진은 open_delay_strikes 를 다 읽을 수 있지만, 기록이 실제로
--   반영되는지(open_delay_strike_counts — 합류 예외·회차 취소·미진행 종료)는 authenticated 가 부를 수 없다.
--   직접 읽어 그리면 "늦게라도 와서 참여해 자동으로 빠진 사람"이 패널티 대상으로 보인다(2026-12-21 첫 주에 실제 1건).
--   판정을 클라에 옮겨 적으면 서버와 어긋날 때 화면이 거짓말을 하므로 서버가 상태까지 정해서 내준다.
--
-- 면제는 기존 open_delay_waive(운영진 게이트, authenticated grant)를 그대로 쓴다 — 여기서 다시 정의하지 않는다.
-- 규칙(기록·반영·가드)은 바꾸지 않는다. 새 함수 하나만 추가한다.
-- 재적용 안전: create or replace · revoke/grant · comment 만 쓴다.
-- ============================================================
set local lock_timeout = '5s';

-- 회차 하나의 기록 목록(운영진 전용). 없으면 빈 배열.
--   state:
--     pending = 반영 예정(아직 공개+60분 전) — [면제] 대상
--     applied = 이미 반영됨(공개+60분 지남) — 면제해도 소용없다
--     joined  = 늦은 취소였지만 결국 와서 합류해 자동 제외
--     void    = 회차가 취소됐거나 미진행 종료(보드 없음)라 자동 제외
--     waived  = 운영진 면제
--   reveal_at = 이 기록이 반영되는(되었던) 공개 시각 R — event_at ∈ [R−7일, R) 인 R.
--     open_delay_reveal_at(event_at) 은 event_at 이하 가장 최근 일요일 18:00(= R−7일)이므로 +7일.
create or replace function public.open_delay_session_strikes(p_session_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
	v_now   timestamptz := public.open_delay_now();
	v_delay interval := make_interval(mins => public.open_delay_minutes());
begin
	if not public.is_admin() then raise exception 'forbidden'; end if;
	return coalesce((
		select jsonb_agg(jsonb_build_object(
				'id',         k.id,
				'member_id',  k.member_id,
				'name',       m.name,
				'kind',       k.kind,
				'event_at',   public.open_delay_iso(k.event_at),
				'reveal_at',  public.open_delay_iso(x.reveal_at),
				'until',      public.open_delay_iso(x.reveal_at + v_delay),
				'state',
					case
						when k.waived_at is not null then 'waived'
						when not public.open_delay_strike_counts(k) then
							case when exists (
									select 1 from public.sessions s
									where s.id = k.session_id
										and (s.status = 'cancelled'
											or (s.status = 'closed'
												and not exists (
													select 1 from public.session_players sp
													where sp.session_id = s.id))))
								then 'void' else 'joined' end
						when v_now >= x.reveal_at + v_delay then 'applied'
						else 'pending'
					end,
				'waived_at',  public.open_delay_iso(k.waived_at),
				'waived_by',  w.name,
				'waive_note', k.waive_note)
			order by k.event_at, k.id)
		from public.open_delay_strikes k
		join public.members m on m.id = k.member_id
		left join public.members w on w.id = k.waived_by
		cross join lateral (
			select public.open_delay_reveal_at(k.event_at) + interval '7 days' as reveal_at) x
		where k.session_id = p_session_id),
		'[]'::jsonb);
end;
$$;
revoke execute on function public.open_delay_session_strikes(bigint) from public, anon;
grant execute on function public.open_delay_session_strikes(bigint) to authenticated;

comment on function public.open_delay_session_strikes(bigint) is
	'운영진 전용: 회차 하나의 늦은 취소·노쇼 기록과 반영 상태(pending/applied/joined/void/waived). 일정 관리 회차 시트의 [면제] 목록용 — 면제 자체는 open_delay_waive. (20261223000000)';
