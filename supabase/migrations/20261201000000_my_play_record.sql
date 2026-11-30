-- 내 정보(/me) '기록' 탭 — 개인 경기 기록(참여 일수·연속 참여·잔디)용 조회 RPC.
--
-- 2026-11-30 승패 기록(경기 결과 입력·ELO)의 진입 경로를 닫으면서(src/lib/rating/featureFlag.ts)
-- 기록 탭을 승패 목록 대신 '얼마나 나왔는지' 위주로 바꿨다. 승패·등급·파트너·게임 종류(혼/남/여복)는
-- 일부러 돌려주지 않는다 — 날짜별 경기 수만 준다. 집계(연속 일수·주 연속·잔디 칸)는 클라 순수 함수
-- (src/lib/stats/playRecord.ts)가 한다.
--
-- 정의
--   · 날짜 키 = 회차 날짜(KST). 모임이 자정을 넘겨 끝나므로 경기 종료 시각으로 날짜를 자르지 않는다.
--       coalesce(s.occurrence_date, (coalesce(s.scheduled_at, s.started_at) at time zone 'Asia/Seoul')::date)
--   · 뛴 경기 = status='completed' 인 matches 중 로스터 4칸(team_a_p1/p2·team_b_p1/p2) 하나가
--     내 session_players 행인 것. match_my_history 와 같은 판정이다.
--     session_players.game_count 는 쓰지 않는다 — matches 와 672행이 어긋난다(2026-11-30 실측).
--   · 지워진 session_players 행 때문에 로스터 칸이 null 이 된 경기는 셀 수 없다(누구 칸이었는지 모름) — 감수.
--
-- 반환
--   {"days":[{"d":"YYYY-MM-DD","g":<경기 수>}, ...  (d 오름차순)],
--    "clubFirstDay": "YYYY-MM-DD" | null}   -- 클럽 전체에서 회원이 뛴 완료 경기가 처음 있었던 회차 날짜(잔디 시작 칸 클램프용)
--
-- 2026-11-30 프로덕션 읽기 전용 실증: 상위 참여 회원 1명 기준 82일 · 501경기(match_my_history 판정의
-- 완료 경기 수 501과 일치), 2026-11-29 = 7경기(세션 365 단독). clubFirstDay 는 회원이 연결된 완료 경기
-- 기준이라 2026-06-29(그 전 2~4월 초기 회차 408경기는 회원 연결이 없다).

create or replace function public.my_play_record()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
DECLARE
  v_me uuid := public.current_member_id();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'member required' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'days', coalesce((
      SELECT jsonb_agg(jsonb_build_object('d', to_char(x.d, 'YYYY-MM-DD'), 'g', x.g) ORDER BY x.d)
      FROM (
        SELECT t.d, count(*)::int AS g
        FROM (
          -- 내 session_players 행에서 출발한다(완료 경기 전체를 훑지 않게). 한 경기에 내 행이 둘일 일은
          -- 없지만 DISTINCT 로 한 경기 한 번만 센다.
          SELECT DISTINCT m.id,
            coalesce(s.occurrence_date, (coalesce(s.scheduled_at, s.started_at) AT TIME ZONE 'Asia/Seoul')::date) AS d
          FROM public.session_players sp
          JOIN public.matches m ON m.session_id = sp.session_id
            AND sp.id IN (m.team_a_p1, m.team_a_p2, m.team_b_p1, m.team_b_p2)
          JOIN public.sessions s ON s.id = m.session_id
          WHERE sp.member_id = v_me
            AND m.status = 'completed'
        ) t
        WHERE t.d IS NOT NULL
        GROUP BY t.d
      ) x
    ), '[]'::jsonb),
    'clubFirstDay', (
      SELECT to_char(min(coalesce(s.occurrence_date, (coalesce(s.scheduled_at, s.started_at) AT TIME ZONE 'Asia/Seoul')::date)), 'YYYY-MM-DD')
      FROM public.sessions s
      WHERE EXISTS (
        -- 회원이 연결된 선수가 뛴 완료 경기가 있는 회차만 — 회원 연결 이전(2~4월 초기) 회차까지 넣으면
        -- 모든 회원의 잔디 앞쪽에 빈 주가 19주씩 생긴다(2026-11-30 실측: 2026-02-21 → 2026-06-29).
        SELECT 1 FROM public.matches m
        JOIN public.session_players sp ON sp.session_id = m.session_id
          AND sp.id IN (m.team_a_p1, m.team_a_p2, m.team_b_p1, m.team_b_p2)
        WHERE m.session_id = s.id AND m.status = 'completed' AND sp.member_id IS NOT NULL
      )
    )
  );
END;
$function$;

revoke execute on function public.my_play_record() from public, anon;
grant execute on function public.my_play_record() to authenticated;
