# 데이터베이스 사용 현황

> **2026-06 리팩토링 반영**: 자동 팀 편성 / 매치 대기열 / pending / 수동매칭 로그 / 팀 후보 슬라이스 제거.
> 메인 기능은 보드(SessionBoard, PixiJS WebGL 자석 칠판). `/session` = 보드, 구 `/session/board` 는 `/session` 으로 리다이렉트.

## 테이블 구조

### sessions
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | BIGSERIAL PK | 세션 ID |
| is_active | BOOLEAN | 활성 세션 여부 |
| court_count | INT | 코트 수 |
| started_at | TIMESTAMPTZ | 시작 시각 |
| ended_at | TIMESTAMPTZ? | 종료 시각 |
| match_assign_count | INT | 누적 코트 배정 횟수 (deficit 기산점) |
| match_state_version | BIGINT | **코트 배정 동기화 v1**(2026-06-22, `20260622130000`). NOT NULL DEFAULT 0. 모든 매치 변경 RPC(`assign_match`/`complete_match`/`set_match_roster`)가 같은 트랜잭션에서 ++. board_drafts 와 동일하게 sessions row(이미 realtime publication 등록)에 두어, postgres_changes UPDATE 가 코트 배정의 신뢰성 있는 change-detection 신호가 된다 → 수신측은 version 갭이면 matches 권위 재조회(`refetchMatches`). broadcast 유실/역전과 무관하게 수렴(원인: matches 단일 broadcast 경로 의존). |
| board_drafts | JSONB? | 보드 "팀 구성중" 멤버십 공유 드래프트 |
| cock_check_enabled | BOOLEAN | **콕 체크 모드**(2026-06-19, `20260619000000`). 디폴트 true. on이면 선수가 콕 제출 확인을 받아야 매칭 대기 상태가 됨 |
| board_drafts_version | BIGINT | **보드 동기화 v2**(2026-06-22, `20260622000000`). NOT NULL DEFAULT 0. board_drafts 낙관적 동시성(쓰기 CAS, `board_save_drafts`) + 수신측 단조성 가드 기준. 쓰기 경로는 `board_save_drafts` RPC(version CAS)로 배선됨(원인3 해소). |
| board_multi_editor | BOOLEAN | 운영진 동시 편집(실험, `20261012010000`). NOT NULL DEFAULT false. true 면 운영진 전원이 편집자이고 편집 락(editor_*)을 쓰지 않는다. 변경은 `admin_set_board_multi_editor` 로만(editor_* 정리 동반). sync bump 감시 대상. |
| editor_client_id | TEXT? | **서버 권위 편집 락**(2026-06-22, `20260622000000`). "보유자" = `editor_client_id != null AND editor_lease_until > now()`. presence 파생 락을 대체(배선 완료) — 편집 락 섹션 참고. |
| editor_name | TEXT? | 편집 보유자 표시명(편집 락) |
| editor_lease_until | TIMESTAMPTZ? | 편집 락 lease 만료 시각. heartbeat(`board_claim_editor` 본인 재호출)로 연장, crash 시 자연 만료로 자동 회수 |

### member_party_rounds / member_party_holds

`20260907010000_member_party.sql`에서 추가. 직접 테이블 접근은 차단하고 인증된 회원의 RPC로만 접근한다.

- `member_party_rounds`: 세션당 현재 라운드 UUID·마감 시각·최근 확정/취소 결과를 보관한다. 첫 누름부터 5초 모집하며 확정되지 않은 라운드는 마감 10초 후 취소한다.
- `member_party_holds`: `(session_id, user_id, client_id)`별 누름을 3초 lease로 보관하고 보드 기기 ID(`board_client_id`)도 저장한다. 현재 편집 기기의 누름은 제외한다(읽기 모드 전용). 회원은 여러 기기에서 눌러도 1명으로 집계되며, 해제는 해당 기기에만 적용된다. 현재 라운드의 하트비트만 연장할 수 있다.
- `20260907020000_member_party_realtime.sql`: 위 두 테이블의 변경 트리거가 `realtime.send`로 기존 `session-bc:<id>` 공개 채널에 `member_party_changed` 이벤트를 발행한다. 페이로드는 `{}`이며 회원 정보는 인증 RPC로만 조회한다. 유효한 lease 갱신은 알리지 않고, 시작·참여·해제·완료·취소를 알린다. 전송 오류는 유효한 DB 변경을 취소하지 않는다. 시간 경과만으로는 이벤트가 생기지 않으므로 lease 만료는 보정 조회로 반영한다.
- RPC는 로그인 회원 연결, 세션 설정, 참여 운영진의 실제 경기, 대기·콕 확인·팀/예약 소속을 검증한다. 4명 미만은 취소한다. 4명 확정은 세션 행 잠금과 보드 버전 CAS로 기존 `board_drafts`에 팀 하나를 추가하고, 기존 동기화 경로로 전파한다. 운영진 편집권은 부여하지 않는다.

### session_players
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | UUID PK | 세션 내 선수 ID |
| session_id | BIGINT FK | 세션 |
| player_id | TEXT | 원본 선수 ID |
| member_id | UUID FK? | 회원 링크(members, 마이그레이션 `20260621060000`, `ON DELETE SET NULL`). 게스트·구 Sheets 선수는 NULL. 월별 콕 지원 판정에 사용(`SessionPlayer.memberId`) |
| name | TEXT | 이름 |
| gender | TEXT | M/F |
| skills | JSONB | 7개 스킬 |
| allow_mixed_single | BOOLEAN | 혼합 단독 배치 허용 여부 |
| status | TEXT | waiting/playing/resting (**pending 제거됨**) |
| game_count | INT | 게임 수 |
| mixed_count | INT | 혼복 게임 수 |
| joined_at_match | INT | 합류 시점 match_assign_count (deficit 기산점) |
| wait_since | TIMESTAMPTZ? | 대기 시작 시각 (휴식 진입 시 NULL, 복귀 시 now()) |
| rest_since_match | INT? | **서버 전용** — 휴식 진입 시 match_assign_count 기록. 복귀 시 `set_player_resting` 이 joined_at_match 를 휴식 구간만큼 전진시켜 deficit 폭증 방지. 클라이언트 타입/transformer 는 읽지 않음 (마이그레이션 `20260615130000`) |
| cock_checked | BOOLEAN | **콕 제출 확인 여부**(2026-06-19, `20260619000000`). 디폴트 false. 매칭 대기 = `(NOT cock_check_enabled) OR cock_checked`. 운영자 확인(`dbSetCockChecked`)으로 true 전환, 미확인 자석은 보드에서 비활성·페어/추천/자동편성 제외 |

> **UNIQUE(session_id, player_id) (2026-06-18, `20260618000000`)**: 같은 세션에 같은 원본 player_id는 단 1 row. 과거 동시 설정 변경이 `insert()`(ON CONFLICT 없음)로 중복 row("독립 인스턴스" → 한 사람이 편성/대기/휴식 동시 공존)를 만들던 버그를 차단. 마이그레이션이 기존 중복을 canonical(playing>game_count>id) 한 row로 병합(matches 참조 재연결, status playing>resting>waiting)·삭제 후 제약 추가. `updateSession` 의 신규 추가는 `upsert(onConflict:'session_id,player_id', ignoreDuplicates:true)`(DO NOTHING)로 변경 — **이 코드는 제약 적용(마이그레이션 A) 후 배포해야 함**.
> **Realtime 구독(2026-06-18)**: `session_players` 를 `supabase_realtime` 퍼블리케이션에 추가 → 아래 postgres_changes 로 row 단위(추가/삭제/상태) 즉시 동기화.

> **제거됨(deprecated)**: `force_mixed`(혼복 우선배치) / `force_hard_game`(빡겜 우선배치) 컬럼.
> 마이그레이션 `20260612120000_remove_legacy_team_formation.sql` 에서 `ALTER TABLE session_players DROP COLUMN IF EXISTS` 로 DROP. 코드 필드·transformer(`rowToSessionPlayer`)·타입(`SessionPlayerRow`)·`DebugMatchModal` 표시까지 전부 제거됨.

### matches
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | UUID PK | 매치 ID |
| session_id | BIGINT FK | 세션 |
| court_id | INT | 코트 번호 |
| game_type | TEXT | 혼복/남복/여복/혼합 |
| team_a_p1/p2 | UUID FK? | A팀 선수 (`ON DELETE SET NULL`) |
| team_b_p1/p2 | UUID FK? | B팀 선수 (`ON DELETE SET NULL`) |
| status | TEXT | playing/completed |
| started_at | TIMESTAMPTZ | 시작 시각 |
| ended_at | TIMESTAMPTZ? | 종료 시각 |
| player_snapshot | JSONB? | **경기 시점 선수 스냅샷**(2026-06-18, `20260618000100`). `[team_a_p1, team_a_p2, team_b_p1, team_b_p2]` 순서 `{id,name,gender,skills}` 배열. 완료 시 `complete_match` 가 기록. 로그/디버그가 이걸로 이름을 표시하므로 선수가 삭제돼도 "?" 대신 당시 이름 유지(인스턴스 미참조). 구 매치는 null → 현재 선수 맵 폴백 → "?" |
| assigned_by | TEXT? | **경기 시작(편성)한 편집자 실명**(2026-06-30, `20260630020000`). `assign_match` 가 `p_name`(=auth.myName, 경기 시작 누른 사람)을 INSERT 시 기록. 로그(MatchCard)에 "편성 OO" 작게 표시. set_match_roster(팀 편집)는 미변경 → "최초 편성자" 고정. 구 매치/미전달은 null → UI 미표시 |

> **코트 이중배정 방지(2026-06-15)**: 부분 유니크 인덱스 `uq_matches_active_court (session_id, court_id) WHERE status='playing'` — 코트당 진행중 매치 최대 1개. 마이그레이션 `20260615120000_prevent_court_double_booking.sql`. 완료(completed) 매치는 대상 아님(코트 재사용 정상).
> **FK 정책(2026-06-16, `20260616000000_db_cleanup.sql`)**: team_*_p* 는 `ON DELETE SET NULL`(NULL 허용) — 선수 삭제 시 매치 기록은 보존되고 참조만 NULL. 진행중(playing) 매치 선수는 `updateSession` 이 `status != 'playing'` 필터로 삭제 제외하므로 활성 매치엔 NULL 이 생기지 않음. 이로써 선수 삭제가 FK 로 막히지 않음.

> **제거된 테이블(deprecated)**: ~~`team_candidates`~~, ~~`manual_match_logs`~~ (`20260612120000`), ~~`pair_history`~~ (`20260727090000` — 동반 이력이 완료 `matches` 파생 그룹 이력으로 대체되어 쌍 단위 누적·테이블 삭제. `docs/TEAM_GENERATION_RULES.md` §4).

### group_settings (2026-06-30, `20260630030000`)
클럽 전역 설정 싱글톤(`id=1`). 회원관리>"콕 설정"(`GroupSettingsModal`)에서 편집.
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | INT PK | 항상 1 (`check (id=1)`) |
| cock_quota_male | INT | 세션 콕체크 1회당 남자가 내는 콕 수(기본 2) |
| cock_quota_female | INT | 세션 콕체크 1회당 여자가 내는 콕 수(기본 1) |
| cock_support_per_month | INT | 회원당 매달 콕 지원 수(기본 1) |
| updated_at | TIMESTAMPTZ | |

RLS: select=authenticated 전체, write=`is_admin()`.

### match_avoid_groups · match_avoid_owner (2026-09-26, `20260926000000`)
같이 매칭하지 않기 묶음. 지정된 한 계정만 쓰는 숨은 설정(보드 코트 현황 롱프레스 → `MatchAvoidModal`). 묶음 안 두 사람은 자동편성에서 같은 경기에 넣지 않는다([규칙](../../../docs/TEAM_GENERATION_RULES.md#같이-매칭하지-않기-2026-09-26)).
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | UUID PK | `gen_random_uuid()` |
| member_ids | UUID[] | members.id 2~4명. check: 개수·1차원·null 없음·중복 없음(`match_avoid_distinct_count`). unique: 정렬한 구성(`match_avoid_key`) — 순서만 다른 같은 묶음 금지(23505) |
| created_at | TIMESTAMPTZ | |

`match_avoid_owner(member_id PK)`: 목록 주인. 정책이 없어 클라이언트 롤은 직접 읽지 못한다. 값은 저장소 밖에서 DB에 직접 넣는다.

RLS: match_avoid_groups select/insert/delete는 `is_match_avoid_owner()`(주인 + 활성)만. 다른 계정은 조회해도 0행, 쓰기는 42501.
RPC `board_selection_rules(p_session_id)` (security definer): 활성 운영진에게 `{ owner, groups }`를 준다. groups는 그 회차 session_players에 2명 이상 있는 묶음의 회원 id들뿐이다. 그 밖의 계정은 `{ owner: false, groups: [] }`.
회원 경기완료 뒤 편성(`member_commit_completion_drafts`, `20261109000000`)은 이 묶음을 security definer 안에서 직접 읽어 후보를 거른다 — 회원에게 묶음은 내려가지 않는다.
클라: `matchAvoid.ts`(fetchBoardSelectionRules/fetchMatchAvoidGroups/createMatchAvoidGroup/deleteMatchAvoidGroup), `matchAvoidStore.ts`.

### cock_support_grants (2026-06-30, `20260630030000`)
회원이 어느 달(ym)에 콕 지원을 소진했는지 1행. 그 달 첫 콕체크 확인이 upsert로 소진(멱등).
| 컬럼 | 타입 | 설명 |
|---|---|---|
| member_id | UUID FK | members (`ON DELETE CASCADE`) |
| ym | TEXT | 'YYYY-MM' (KST) |
| session_id | BIGINT FK? | 소진된 세션(참고, `ON DELETE SET NULL`) |
| granted_at | TIMESTAMPTZ | |
| | PK | (member_id, ym) = 멱등 |

RLS: select=authenticated 전체, insert=authenticated(보드 편집자가 콕체크로 소진). 클라: `clubSettings.ts`(fetchGroupSettings/updateGroupSettings/fetchCockSupportUsed/grantCockSupport). 콕체크 모달(`CockCheckModal`)이 회원 단건 조회로 "이번 달 지원 미사용 → 남:1개만/여:안 내도 됨" 노출, `confirmCock` 가 소진.

### 경기 결과 · ELO (2026-11-09, `20261109000000`)
설계/계약: `docs/MATCH_RESULT_ELO_SPEC.md`. ELO 는 v1 에서 **표시용**(등급 테두리)이고 팀 편성은 읽지 않는다.
네 테이블 모두 RLS on, **직접 쓰기 정책·권한 없음**(RPC 전용, anon/authenticated 의 INSERT/UPDATE/DELETE/TRUNCATE 회수).

**match_results** — 경기 1건당 결과 1행(첫 입력이 확정, 정정은 운영진만)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| match_id | UUID PK FK | matches (`ON DELETE CASCADE`) |
| session_id | BIGINT | 참고용 |
| game_type | TEXT | 기록 시점 matches.game_type |
| a1, a2, b1, b2 | UUID FK? | **members.id**(영속 신원, session_players 아님). **실제 편**의 `session_players.member_id` 를 박제(2026-11-10부터, 그 전엔 로스터 = 보드 나눔). 게스트·브리지 없음=NULL. members 삭제 시 `SET NULL` |
| teams | JSONB? | 실제 편 `session_players.id` `[a1,a2,b1,b2]`(2026-11-10, `20261110000000`). 결과 입력 때 고친 편(보드는 4명 그룹만 정한다). NULL = 이 컬럼 이전 행 → 로스터(보드 나눔)로 읽는다 |
| winner | TEXT | `'A'`/`'B'`(실제 편 기준 — `teams`/a1..b2 의 A편. `teams` NULL 이면 matches team_a/team_b) |
| rated | BOOLEAN | 점수 반영 여부. false = `혼합` 경기 · member_id NULL 선수 · 4명 미충족 |
| recorded_by / recorded_at | UUID? / TIMESTAMPTZ | 입력자 members.id(서버 직접 호출은 NULL) |
| corrected_by / corrected_at | UUID? / TIMESTAMPTZ? | 운영진 정정 |

RLS select: 4명 본인(`current_member_id() in (a1,a2,b1,b2)`) 또는 운영진.

**member_ratings** — 회원별 현재 점수. 첫 반영 때 lazily 생성(행 없음 = seed 로 간주)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| member_id | UUID PK FK | members (`ON DELETE CASCADE`) |
| rating | INT | 현재 점수 |
| games / wins / losses | INT | 반영된 경기 수(K 판정·배치 표시) |
| updated_at | TIMESTAMPTZ? | |

**rating_events** — 반영 1건 = 경기×회원 1행. `unique(match_id, member_id)`. 컬럼 `before/after/delta`(INT), `expected`(NUMERIC, 소수 4자리), `won`. match `ON DELETE CASCADE`, member `ON DELETE CASCADE`. 재생(`ratings_recompute_all`) 때 통째 다시 만든다.
member_ratings·rating_events RLS select: 본인 또는 운영진.

**match_completion_grants** — 회원 완료 뒤 그 코트 그룹 보드 편성 **1회 저장 권한**. 편집락(editor_*)을 열지 않고 경기 단위 토큰으로 범위를 좁힌다.
`match_id`(PK FK matches CASCADE) · `session_id` · `court_id` · `member_id`(완료한 회원) · `created_at` · `used_at`(소모 시각). select 정책 없음(클라 비노출).

ELO 규칙(서버 권위, 클라 미러 `src/lib/rating/elo.ts`):
- seed `elo_seed(grade)` = 1000 + 100×grade(1~10), 그 외(없음/0/범위 밖/숫자 아님) 1500. grade 는 `members.skills->>'grade'` **현재 값**.
- 팀 전력 0.6×약한 쪽 + 0.4×강한 쪽, `E_A = 1/(1+10^((R_B−R_A)/400))`, K `elo_k(games)` = games<10 → 40, 아니면 20.
- `Δ = round(K × (S − E))` — Postgres numeric round(**.5 는 0에서 먼 쪽**). 같은 팀은 같은 E·각자 K.
- 점수 쓰기는 advisory xact lock(`hashtext('public.member_ratings')`)으로 전부 직렬화, member_ratings 는 member_id 순 `FOR UPDATE`.

---

## RPC 함수 (Postgres)

| RPC | 시그니처 | 용도 |
|---|---|---|
| `assign_match` | (코트 배정 파라미터) | matches INSERT(**assigned_by=p_name**, 2026-06-30 `20260630020000`: 경기 시작 누른 편집자 실명 기록) + players→playing + match_assign_count++ **+ match_state_version++**(2026-06-22, `20260622130000`: 코트 동기화 신호). 코트 점유 시 `unique_violation`→`RAISE EXCEPTION 'court already assigned'`(dbAssignMatch=false 처리). **서버 가드**(2026-10-12 `20261012000000`): sessions 행 `FOR UPDATE`(진행 세션만, 아니면 `'session closed'`) · 4인 non-null·distinct(`'four distinct players required'`) · 같은 세션 진행 경기 중복 거부(`'players already playing'`) · 선수 UPDATE 를 `session_id` 고정 + `status<>'playing'` 로 4행 아니면 `'players not ready'`(휴식·콕 미확인 시작은 허용 유지). 클라 `matchGuardMessage` 가 토스트로 매핑 |
| `complete_match` | `(p_match_id UUID, p_session_id BIGINT, p_game_type TEXT, p_team_a_p1/p2 UUID, p_team_b_p1/p2 UUID)` | match→completed + **player_snapshot 기록**(2026-06-18) + players→waiting(game_count++/혼복 남자 mixed_count++) **+ match_state_version++**(`20260622130000`). pair_history UPSERT는 `20260727090000`에서 제거(동반 이력=완료 matches 파생). 시그니처 불변(스냅샷은 RPC 내부에서 session_players로부터 생성). `20261012000000`: sessions `FOR UPDATE` 선행 · `session_id` 고정 · 선수 갱신/스냅샷은 클라 p_team_* 대신 matches 의 **실제 로스터**(RETURNING) 사용. `20261109000000`: 가드(세션 잠금 → 편집 락) 뒤 갱신을 `_complete_match_apply` 로 위임(회원 완료와 공유, 동작·예외·반환 불변) |
| `set_match_roster` | `(p_match_id UUID, p_session_id BIGINT, p_team_a_p1/p2 UUID, p_team_b_p1/p2 UUID, p_removed_ids UUID[], p_added_ids UUID[])` | **경기 로스터 수정 원자 RPC**(2026-06-22, `20260622130000`, 기존 직접 UPDATE 대체). playing 매치의 4슬롯 교체 + removed→waiting + added→playing + match_state_version++ 를 단일 트랜잭션. 변경 선수(removed+added) 반환(클라 broadcast 용). game_count 는 완료 시점에만 집계하므로 미변경. `20261012000000`: sessions `FOR UPDATE` · removed/added 를 **서버가 현재 로스터와 비교해 계산**(p_removed_ids/p_added_ids 무시, 시그니처 유지) · added 가 다른 진행 경기에 있으면 `'players already playing'` · 선수 UPDATE `session_id` 고정 |
| `load_session_state` | `(p_session_id BIGINT)` | **세션 상태 단일 스냅샷**(2026-06-22, `20260622140000`). board_drafts+version+match_state_version+court_count+editor_*+진행중 matches 를 단일 SELECT(같은 MVCC 시점)로 JSONB 반환. 재구독 catch-up·CAS 충돌 복구에서 팀 편성/코트 배정 두 권위를 "같은 시점"으로 수렴. 클라 `dbLoadSessionState`(sessionStore `resyncFromServer`). |
| `set_player_resting` | `(p_session_player_id UUID, p_session_id BIGINT, p_resting BOOLEAN)` | status 휴식/복귀 전환. 복귀 시 joined_at_match 를 휴식 구간만큼 전진(deficit 보정) + wait_since 리셋. 갱신 선수 반환 (`20260615130000`) |
| `board_claim_editor` | `(p_session_id BIGINT, p_client_id TEXT, p_name TEXT, p_lease_seconds INT=20)` | **보드 동기화 v2**(2026-06-22, `20260622000000`). 편집권 획득/연장(heartbeat) CAS. 조건부 UPDATE `WHERE editor IS NULL OR lease<now() OR editor=client` → row-lock 직렬화로 동시 호출 중 정확히 1명만 비-0행 수신(이중 편집권 차단). 결과 row(o_client_id/o_name/o_lease_until) 반환, 0행=획득 실패. 클라 `dbBoardClaimEditor`+heartbeat(7s). |
| `board_handoff_editor` | `(p_session_id BIGINT, p_from_client_id TEXT, p_to_client_id TEXT, p_to_name TEXT, p_lease_seconds INT=20)` | 편집권 명시 양도. 보유자 본인(`WHERE editor=from`)만 대상에게 이전. 클라 `dbBoardHandoffEditor`(BoardToolbar "넘기기"). |
| `board_takeover_editor` | `(p_session_id BIGINT, p_client_id TEXT, p_name TEXT, p_lease_seconds INT=20)` | **편집권 강제 탈취**(2026-06-23, `20260623050000`). 명시 "편집 권한 가져오기" 전용. lease 조건 **없이**(`WHERE id=session`만) 호출자를 편집자로 덮어쓴다 — `board_claim_editor`(CAS)가 활성 보유자의 유효 lease를 못 뺏어 가져오기가 되돌아가는 문제 해결. 직전 보유자는 다음 heartbeat(CAS) 거부 + 실시간 row 수신으로 읽기 모드로 수렴. 클라 `dbBoardTakeoverEditor`(sessionStore `claimEditor`). |
| `board_release_editor` | `(p_session_id BIGINT, p_client_id TEXT)` | 편집권 해제(정상 이탈: unsubscribe/pagehide). 보유자 본인만. crash 시는 lease 만료가 백업. |
| `board_save_drafts` | `(p_session_id BIGINT, p_client_id TEXT, p_name TEXT, p_payload JSONB, p_base_version BIGINT, p_lease_seconds INT=20)` | board_drafts 낙관적 버전 CAS 쓰기 **+ self-claim**. `WHERE version=base AND (editor IS NULL OR lease<now() OR editor=client)` 통과 시 board_drafts 교체+version+1+editor_*=호출자(쓰면서 락 획득/연장). 새 version 반환, 0행이면 NULL(충돌/타인 점유) → 통째 last-writer-wins 손실·조용한 실패 차단. self-claim이라 사전 claim 없이 첫 쓰기가 락을 잡음(데드존 없음). 클라 `dbBoardSaveDrafts`(boardStore `pushDraftsToRemote`, 직렬화+충돌 시 resync). |
| `admin_set_board_multi_editor` | `(p_session_id BIGINT, p_on BOOLEAN)` | **운영진 동시 편집(실험) 토글**(2026-10-12, `20261012010000`). 운영진만. `sessions.board_multi_editor`=p_on 과 `editor_*`=NULL, `board_drafts_version`+1(내용 불변 — 전환 전에 출발한 저장을 CAS 로 실패시킴)을 **한 UPDATE** 로(값이 같으면 no-op) → 같은 행 이벤트로 함께 도착 + sync bump. ON 세션: `board_assert_editor`=운영진만(self-claim 없음) · `board_save_drafts`=버전 CAS 만(editor_* 미갱신) · claim/takeover/handoff=no-op · 회원 파티는 운영진 계정을 편집자로 보고 제외. OFF 세션은 기존 본문 그대로. 클라 `dbAdminSetBoardMultiEditor`(sessionStore `setBoardMultiEditor`, 보드 툴바 '동시 편집'). 플래그는 `load_session_state`·sessions 행 양쪽으로 읽는다(`multiEditor`). |
| `member_complete_match` | `(p_match_id UUID, p_session_id BIGINT, p_winner TEXT=NULL, p_team_a UUID[]=NULL) → JSONB` | **회원 경기 완료**(2026-11-09, `20261109000000`). sessions `FOR UPDATE` 선행(진행 세션 아니면 `55000 'session not active'`) → 호출자 `current_member_id()` 가 그 경기 로스터 `session_players.member_id` 에 없으면 `42501 'not in match'`(경기 상태와 무관하게 먼저 판정) → `_complete_match_apply`(complete_match 와 같은 갱신, 이미 완료/없음은 `'Match already completed or not found'`) → `match_completion_grants` 생성 → p_winner 가 A/B 면 결과 기록(실제 편 p_team_a, 2026-11-10 `20261110000000`. 편 오류 `22023 'invalid teams'` 면 완료까지 롤백). 편집락 가드 없음. 반환 `{players:[session_players 행…], result: 결과JSON\|null, courtId}` |
| `match_result_submit` | `(p_match_id UUID, p_winner TEXT, p_team_a UUID[]=NULL) → JSONB` | 결과 입력/보충. `p_team_a` = 실제 A편 session_players.id 2개(NULL=보드 나눔, 2명·서로 다름·로스터 안이 아니면 `22023 'invalid teams'` — exists 판정보다 먼저), winner 는 그 A편 기준. 로스터 4명 또는 운영진(`42501 'not in match'`). 결과가 이미 있으면 변경 없이 `status:'exists'`. 없으면 경기 `completed`(`55000 'match not completed'`) · `ended_at` 7일 이내(`55000 'result window closed'`) 확인 후 기록·증분 반영 `status:'recorded'`. 없는 경기 `P0002 'match not found'`, winner 오류 `22023 'invalid winner'` |
| `match_result_admin_set` | `(p_match_id UUID, p_winner TEXT, p_team_a UUID[]=NULL) → JSONB` | 운영진 정정(`42501 'admin only'`). 기간 제한 없음. NULL=삭제. 편도 고친다: 결과가 있으면 `p_team_a` NULL=기록된 편 유지, 없으면 보드 나눔. 이긴 둘·진 둘이 같으면(A/B 표기만 다름) `unchanged`. 변경이 있으면 `ratings_recompute_all()`. `status`: `recorded`/`corrected`/`deleted`/`unchanged` |
| `rating_my_summary` | `() → JSONB` | `{rating, games, wins, losses, seeded}`. 행이 없으면 seed 값·games 0·`seeded:true`(=아직 반영된 경기 없음) |
| `match_my_history` | `(p_limit INT=30, p_before TIMESTAMPTZ=NULL) → JSONB` | 내가 뛴 완료 경기 최신순 배열(p_limit 1~100 로 자름, `p_before` 는 ended_at 미만 커서). 항목 `{matchId, sessionId, endedAt, gameType, courtId, mySide, teamA/teamB:[{spId,memberId,name,gender}], winner, rated, delta, ratingAfter, canSubmit}`. teamA/teamB/mySide 는 **실제 편**(결과의 `teams`, 없으면 로스터 — 2026-11-10). 이름·성별은 회차 session_players, 없으면 player_snapshot 의 같은 id 원소 폴백 |
| `my_play_record` | `() → JSONB` | 내 개인 경기 기록(내 정보 '기록' 탭, 2026-12-01 마이그레이션). `{days:[{d:'YYYY-MM-DD', g}] (d 오름차순), clubFirstDay}`. d = 회차 날짜 KST(`occurrence_date`, 없으면 `scheduled_at`/`started_at` 의 KST 날짜 — 경기 종료 시각 아님), g = 그날 내가 로스터 4칸에 든 `completed` 경기 수(`session_players.game_count` 는 안 씀). clubFirstDay = 클럽 전체에서 회원이 연결된 선수가 뛴 첫 완료 경기 회차 날짜(잔디 시작 클램프, 현재 2026-06-29). 승패·파트너·게임 종류는 돌려주지 않는다 |
| `member_commit_completion_drafts` | `(p_session_id BIGINT, p_match_id UUID, p_base_version BIGINT, p_payloads JSONB) → JSONB` | 회원 완료 뒤 보드 편성 1회 CAS 저장. `p_payloads` = 후보 배열(1~6, 우선순위 순). sessions `FOR UPDATE` → 본인 grant(미사용·3분 이내) 없으면 `42501 'no completion grant'` → 배열/원소(object, teams/reservations 배열) 아니면 `22023 'invalid payload'` → 버전 불일치 `{status:'stale', version}`(grant 미소모) → 앞에서부터 사람을 내리지 않고(현재 anchor 는 anchor 로, 예약은 그대로이거나 승격) `match_avoid_groups` 한 묶음의 회원 둘을 새로 짝짓지 않은(현재 보드에서 이미 함께였던 짝은 허용) 첫 후보 저장 `{status:'ok', version, chosen}`(board_drafts 교체·version+1·grant 소모) / 전부 걸리면 `{status:'rejected'}`(저장 없음·grant 소모, 사유 비공개). **editor_* 를 건드리지 않음** |

결과JSON(`member_complete_match.result`, `match_result_submit`/`admin_set` 본문): `{matchId, winner, rated, recordedBy, recordedAt, delta, ratingAfter, games}` — delta/ratingAfter/games 는 **호출자 기준**(미반영·로스터 밖이면 null).
내부 함수(실행권 회수): `elo_seed(int)` · `elo_k(int)` · `_member_seed(uuid)` · `_complete_match_apply(uuid, bigint, text)`(complete_match 1·3·4·5 단계 원문, 이제 `complete_match` 도 가드 뒤 이걸 호출) · `_rating_apply(uuid)` · `_match_result_record(uuid, text, uuid, uuid[])`(2026-11-10: 실제 편 p_team_a) · `_match_result_json(uuid, uuid)` · `_completion_team_sets(jsonb)`(팀별 anchor ∪ 예약 집합) · `_completion_avoid_violation(bigint, jsonb, jsonb)`(회원 편성 후보의 묶음 위반 판정) · `_match_roster(uuid[], jsonb)`(로스터 NULL 칸 = 선수 행 삭제 → player_snapshot 같은 자리 id 로 메움) · `_match_split(uuid, uuid[])`(로스터+p_team_a → 실제 편 sp id 4개, 검증·정규화) · `_match_teams_array(jsonb)` · `_pair_key(uuid[])` · `_match_slot_json(jsonb, uuid)`(기록 한 칸, 스냅샷 폴백) · `ratings_recompute_all()`(member_ratings/rating_events 비우고 rated 결과를 `matches.ended_at` 순으로 재생).

> **제거된 RPC(deprecated)**: ~~`save_team_candidates(BIGINT, JSONB)`~~, ~~`save_match_queue(BIGINT, JSONB)`~~, ~~`activate_pending_player(BIGINT, UUID)`~~.
> ~~`swap_match_player(UUID, BIGINT, TEXT, UUID, UUID)`~~ — `20260615140000` 에서 추가됐으나 미사용으로 `20260616000000_db_cleanup.sql` 에서 DROP. **경기 수정(로스터 변경)은 `20260622130000` 부터 `set_match_roster` RPC**로 원자 처리(이전엔 클라가 matches/session_players 를 직접 UPDATE, 동기화 없음 — H3).

## API 함수 목록

### api.ts
| 함수 | 호출 위치 |
|---|---|
| `fetchActiveSession()` | appStore |
| `fetchSessionSnapshot(sessionId)` | appStore, sessionStore |
| `startSession(...)` | appStore |
| `updateSession(...)` | appStore |
| `fetchAllSessions()` | LogPage |
| `fetchMatchLogs(sessionId)` | LogPage |
| `fetchSessionPlayers(sessionId)` | LogPage |
| `dbClearSessionLogs(sessionId)` | LogPage |
| `fetchSessionSettingsForConflictCheck(...)` | SessionSetup |
| `fetchSessionPlayerForConflictCheck(...)` | SessionSetup |
| `dbBoardSaveDrafts(sessionId, clientId, name, payload, baseVersion)` | boardStore `pushDraftsToRemote` (board_drafts version CAS 저장, →새 version\|null) |
| `dbLoadSessionState(sessionId)` | sessionStore `resyncFromServer`/`onResync` — `load_session_state` RPC: board_drafts+version+matches+match_state_version+editor_* 단일 스냅샷 재조회(`dbLoadSessionRow` 대체) |
| `dbLoadMatches(sessionId)` | sessionStore `refetchMatches` — 진행중 matches 단일 SELECT(match_state_version 갭 catch-up 시 코트 재구성) |
| `dbBoardClaimEditor/HandoffEditor/ReleaseEditor(...)` | sessionStore 편집 락 (획득·heartbeat/양도/해제) |

> **제거됨(deprecated)**: ~~`dbSaveTeamCandidates`~~, ~~`dbSaveMatchQueue`~~ (SessionMain 삭제로 호출처 소멸).

### memberParty.ts

| 함수 | 호출 위치 |
|---|---|
| `fetchMemberPartyState(sessionId)` | `useMemberParty` — 사용 가능 여부·현재 누름·공유 마감·최근 결과 조회 |
| `setMemberPartyHold(sessionId, clientId, holding, roundId, boardClientId)` | `useMemberParty` — 읽기 기기의 본인 참여/해제와 1초 하트비트. 새 누름만 `roundId=null` |
| `finishMemberParty(sessionId, roundId, playerIds, boardVersion, boardClientId)` | `useMemberParty` — 현재 누름 중 기존 매칭 로직이 선택한 4명 제안, 읽기 모드·참가·버전 서버 검증 후 원자적 확정 |

회원 파티는 별도 세션 설정 없이 참가 운영진이 전원 경기 중일 때 자동으로 제공된다. 서비스 적용 시 `20260907010000_member_party.sql`, `20260907020000_member_party_realtime.sql` 순서로 적용한다. 추가 채널이나 `postgres_changes` publication 등록은 필요하지 않으며 기존 Supabase Realtime Broadcast를 사용한다. 새 상태 RPC의 `realtimeEnabled: true`와 채널 연결이 확인되면 알림 기반 조회와 보정 조회(모집 3초/대기 25초)를 사용한다. 구버전 서버나 연결 장애 시 기존 조회 간격(모집 1초/대기 3초)을 유지하며, 누르는 기기의 1초 lease 갱신은 항상 필요하다.

### actions.ts
| 함수 | 호출 위치 |
|---|---|
| `dbAssignMatch(...)` | sessionStore |
| `dbCompleteMatch(...)` | sessionStore |
| `dbUpdateSessionPlayer(id, gender, skills)` | appStore (선수 정보 변경 — gender/skills 직접 UPDATE) |
| `dbSetPlayerResting(id, sessionId, resting)` | sessionStore (`setResting` → `set_player_resting` RPC) |
| `dbSetMatchRoster(sessionId, matchId, teamA, teamB, removed, added)` | sessionStore (`handleSetMatchRoster`: 경기 로스터 수정 → `set_match_roster` RPC 원자 처리 + match_state_version++. 변경 선수 반환 → `match_roster_updated` broadcast + version 갭 catch-up 으로 모든 기기 수렴) |
| `dbEndSession(sessionId)` | sessionStore (`handleEndSession`: `sessions.is_active=false`) |

> **제거됨(deprecated)**: ~~`dbToggleResting`~~, ~~`dbToggleForceMixed`~~, ~~`dbToggleForceHardGame`~~, ~~`dbLogManualMatch`~~, ~~`dbActivatePendingPlayer`~~, ~~`dbSwapMatchPlayer`~~, ~~`dbLoadSessionRow`~~(→`dbLoadSessionState`로 통합). 휴식 전환은 `dbSetPlayerResting`(RPC), 경기 로스터 수정은 `dbSetMatchRoster`→`set_match_roster`(RPC)로 분리.
> **재추가됨**: `dbEndSession` (세션 종료) — 보드 헤더 [세션 종료] 버튼 → `handleEndSession` → `is_active=false`. 다른 클라이언트는 `is_active` postgres watch 로 종료 감지(`session_ended` 브로드캐스트는 미사용).

---

## 데이터 흐름

### 세션 시작
```
appStore.startOrUpdateSessionAction()
  ├─ api.startSession() → DB: INSERT sessions(match_assign_count=0), session_players(status='waiting')
  └─ sessionStore.initialize(clientState) → 클라이언트 상태 초기화 (보드)
```

### 세션 로드 (새로고침 / 재접속)
```
appStore.loadSessionAction() / checkActiveSessionAction()
  ├─ api.fetchSessionSnapshot() → DB: SELECT sessions, session_players, matches(playing 전체 + completed 최소컬럼 — 그룹 이력·lastGameType 시드용)
  ├─ transformers.snapshotToClientState() → ClientSessionState 변환 (boardDrafts·lastGameType 포함)
  └─ sessionStore.initialize(clientState) → 클라이언트 상태 초기화
```

### 매치 배정
```
sessionStore.handleAssign(courtId)
  ├─ actions.dbAssignMatch() → RPC assign_match: INSERT match, UPDATE players→playing, match_assign_count++
  ├─ applyBroadcast("match_started") → 로컬 상태 업데이트
  └─ sendBroadcast() → 다른 클라이언트에 전파
```

### 매치 완료
```
sessionStore.handleComplete(courtId)
  ├─ actions.dbCompleteMatch() → RPC complete_match: match→completed, players→waiting
  ├─ applyBroadcast("match_completed") → 로컬 상태 업데이트 (updatedPlayers 반영)
  └─ sendBroadcast() → 다른 클라이언트에 전파
```

### 휴식 전환
```
sessionStore (휴식 토글)
  ├─ actions.dbUpdateSessionPlayer() → DB: UPDATE session_players SET status='resting'|'waiting'
  └─ sendBroadcast("player_updated") → 갱신된 선수 전파
```

### 보드 추천 (DB 미사용)
```
보드 "팀 구성중" 빈 슬롯(+) 클릭
  └─ recommendTeammates(confirmed, pool, ctx) → 후보 순위(클라이언트 계산, DB 저장 없음)
```

---

## 브로드캐스트 이벤트

`BroadcastPayload` 유니온(broadcast.ts) 6종. 채널은 `self: false`(자기 이벤트 미수신). **broadcast 는 즉시성(best-effort)만 담당 — 권위 수렴은 version(matches=match_state_version, board=board_drafts_version) 비교 → 갭이면 권위 재조회.**

| 이벤트 | 발생 시점 | 수신 처리 |
|---|---|---|
| `match_started` | 매치 코트 배정 | 코트에 매치 추가, 대기열에서 선수 제거 |
| `match_completed` | 게임 완료 | 코트 비움, 선수→대기열, groupHistory 누적(matchId dedup) (updatedPlayers) |
| `match_roster_updated` | 경기 로스터 수정(`set_match_roster`) | 코트의 teamA/B 교체 + 상태 바뀐 선수 upsert (2026-06-22, H3 해결 — 이전엔 broadcast 없었음) |
| `session_refresh_required` | 설정 대변경 후 | DB 전체 재로드 |

> **제거된 이벤트(deprecated)**: ~~`player_status_changed`~~(→ `player_updated` 로 통합), ~~`session_updated`~~,
> ~~`player_force_mixed_changed`~~, ~~`player_force_hard_game_changed`~~, ~~`candidates_updated`~~, ~~`session_ended`~~, ~~`pending_team`~~,
> ~~`player_updated`~~(2026-07 Realtime 감축 — `session_players` postgres_changes로 수렴, 발신자만 로컬 반영),
> ~~`board_drafts_updated`~~(2026-07 Realtime 감축 — sessions-row UPDATE(board_drafts+version)로 수렴).

> **매치 broadcast 는 즉시성 전용, 권위는 catch-up**(2026-06-22): `match_started`/`match_completed`/`match_roster_updated` 를 놓치거나 순서가 역전돼도, 모든 매치 RPC 가 올린 `sessions.match_state_version` 갭을 postgres_changes 가 감지해 `refetchMatches`(matches 권위 재조회)로 수렴한다. 따라서 broadcast 페이로드에는 version 단조 가드를 두지 않는다(refetch 가 항상 최신 DB 로 교정).

## Realtime postgres_changes (2026-06-18)

`session-meta:{id}` 채널이 두 테이블을 row 단위로 감시한다.
- `sessions` UPDATE → **단일 `onSessionRowUpdate(row)`**(2026-06-22): `is_active`(세션 종료) + `match_assign_count` + **`board_drafts`/`board_drafts_version`(catch-up, 원인1)** + **`match_state_version`(코트 배정 catch-up, `20260622130000`)** + **`editor_*`(서버 권위 편집 락, 원인2)**를 한 row에서 처리. board_drafts는 broadcast(self:false) 누락 시 이 DB UPDATE로 수렴하고(`applyDraftsIfNewer` 단조 가드); **match_state_version 갭이면 `refetchMatches`(matches 권위 SELECT)로 코트 배정을 수렴**(broadcast 유실/역전·H1/H2 해결). 편집 락 변화도 같은 이벤트에 동승(`setCachedEditorFromRow`→`recomputeLock`). 이중 도착·자기 echo는 version 단조(`<=` 스킵)로 멱등. meta 채널 SUBSCRIBED(재연결) 시 `onResync`→`resyncFromServer`(`dbLoadSessionState`)로 **board_drafts+matches+버전+락을 단일 트랜잭션 스냅샷으로 1회 재조회**(두 권위 시점 일치, 옵션 B)해 재구독 공백을 메운다.
- **`session_players` `*`(INSERT/UPDATE/DELETE, filter `session_id`)**: 선수 추가/삭제/상태를 **즉시** 모든 기기에 전파(`sessionStore.onSessionPlayersChange`). DELETE→Map 제거+보드 자동 재정합(`initializeFromPool`), INSERT/UPDATE→`rowToSessionPlayer` upsert. broadcast(`player_updated` 등)와 이중 적용돼도 id 기반 upsert라 idempotent — broadcast 누락/지연·낙관적 반영 실패 시에도 DB 로 수렴(중복/미동기화/다중상태 방지). 코트(경기중)는 여전히 broadcast 가 담당(이 핸들러는 session_players Map 만 갱신).

> **`sessions` publication 정식 승격(2026-06-22, `20260622000000`)**: 기존엔 `docs/migration.sql` 수동 스크립트로만 `supabase_realtime` 에 추가돼 환경 드리프트가 있었다. Phase 0 마이그레이션이 `pg_publication_tables` 멱등 가드로 정식화. (sessions 는 UPDATE 만 구독·DELETE 필터 미사용이라 REPLICA IDENTITY 는 DEFAULT 로 충분 — payload.new 는 전체 컬럼 포함.)

## 편집 락 (서버 권위 — sessions.editor_* 컬럼, 2026-06-22 board 동기화 v2)

편집 보유자를 **단일 DB row(`sessions.editor_client_id`/`editor_name`/`editor_lease_until`)**가 결정한다. presence 다수결이 아니라 서버 권위라 presence 부분 동기화로 인한 **이중 편집권(원인2)이 구조적으로 불가능**하다. (이전 presence 파생 락 `computePresence`/`nextClaimAt`은 폐기.)

- **식별자**: `editor_client_id`에는 **로그인 사용자 id(`user.id`, 사람 단위)** 를 저장한다(2026-06-23). 같은 사람의 리로드·다른 탭·다른 기기는 같은 id라 `editor=client` 분기로 자기 lease를 즉시 재획득(자기 잠금 없음). 미로그인 등 부재 시에만 탭 단위 영속 `clientId`(sessionStorage) 폴백. (이전: 연결마다 randomUUID라 리로드 시 직전 lease에 묶여 20s 자기 잠금이 발생.)
- **보유자** = `editor_client_id != null`(**신원만 — sticky**). `computeLockFromRow`로 `isEditor`/`holderClientId`/`holderName`/`lockFree` 산정. **2026-07 변경**: 하트비트·lease 만료 폐기 → 락은 만료로 자동 해제되지 않고 명시 이동으로만. `editor_lease_until`은 잔존하나 판정 미사용(마이그레이션 `20260717000000`).
- **획득**: (a) **진입 1회 자동 점유** — 세션 opener가 자유 보드에 들어오면 `useSessionBoardEffects`의 one-shot(`autoClaimTriedRef`)이 자유+혼자+운영진일 때 `claimEditingIfFree`로 점유. **"진입 1회만"**이라 이후 편집자 이탈로 free가 돼도 **재점유 안 함**(연속 재점유 `maybeClaimIfAlone`·reeval·창복귀 재점유는 폐기 → 호깅/플래핑 방지). ⚠️ 이 진입 자동점유를 없애면 opener가 콕체크 등 편집 불가(편집이 전부 isEditor 게이팅) — 실제 회귀 발생해 복구함. (b) **"편집 권한 가져오기"**(`claimEditor`→`board_takeover_editor`). 자유(lockFree)면 다이얼로그 없이 즉시 점유, 활성 보유자면 확인 후 무조건 탈취(탈취당한 보유자는 실시간 row 수신으로 보기 전용 수렴 + `EditorTakenNotice` 다이얼로그). **드래그 편집 self-claim은 폐기**(2026-07-22) — `claimEdit`는 이제 `isEditor`만 반환한다. 자유 상태여도 드래그로 암묵 점유하지 않으므로, 편집자가 이탈해 free가 돼도 관전자는 계속 보기 전용이고 버튼으로만 편집권을 얻는다.
- **해제/회복**: 정상 이탈(unsubscribe/pagehide)→`board_release_editor`(→ `editor_client_id=null`, 자유). crash/강제종료면 락이 붙잡히지만(만료 없음) 다른 클라가 "편집 권한 가져오기"로 언제든 회수.
- **양도**: 보유자가 접속자 모달에서 "넘기기"(`board_handoff_editor`)로 명시 이전.
- **stale 콜백 방어**: `lockEpoch`(권위 변경마다 증가)로 in-flight 점유 RPC(`claimNow`)의 늦은 `.then`이 handoff/세션전환 후 상태를 덮어쓰지 못하게 가드.
- presence(`session-bc:{id}`)는 이제 **접속자 목록 표시 전용**(`computePresenceList`) — 편집권 election에 쓰지 않는다. 비편집자는 멤버십 변경 차단(보기 전용)이되 broadcast/catch-up은 정상 수신.


## 보드 동기화 v2 롤아웃 현황 (2026-06-22)

세션 보드 팀 동기화 버그(관전자 팀 미표시 · 하드 새로고침 고착 · 이따금 이중 편집권)의 근본 원인 4건을 단계적으로 수정 중. 단일 편집자 + 신뢰성 있는 실시간 관전 + DB 진실원천 모델(CRDT 미도입).

| Phase | 내용 | 상태 |
|---|---|---|
| 0 | 마이그레이션 `20260622000000`: `editor_*`/`board_drafts_version` 컬럼 + 락/CAS RPC 4종 + sessions publication 멱등 승격. 클라 미사용(dormant). | ✅ 완료(스키마) |
| 1 | **관전자 렌더 수정(원인4)**: `SessionBoard` 의 `applyRemoteDrafts` effect 가 자석(`magnets`) 로드 전 영구 bail 하던 것을 제거하고 `magnetCount` 를 deps 에 추가 → 자석이 `boardDrafts` 보다 늦게 로드돼도 재적용되어 관전자가 팀을 그린다. (자석은 `applyRemoteDrafts` 가 add/remove 안 하므로 재실행 루프 없음.) | ✅ 완료 |
| 2 | **DB catch-up(원인1)**: `sessions` UPDATE 핸들러(`onSessionRowUpdate`)가 `board_drafts`/version을 읽어 broadcast 누락 보정 + 재구독 시 `onResync`→`resyncFromServer`(`dbLoadSessionRow`) 1회 재조회. version 단조 가드(`applyDraftsIfNewer`)로 broadcast/catch-up 역전·자기 echo 멱등. | ✅ 완료 |
| 3 | **쓰기 CAS(원인3·5)**: `dbSaveBoardDrafts`(통째 LWW, 제거됨) → `board_save_drafts` RPC(version CAS + self-claim). `pushDraftsToRemote`가 base_version 동반 호출 + `draftsSaveInFlight`/`pendingDraftsPayload` 직렬화(자기충돌 방지) + 0행 충돌 시 `resyncFromServer`(서버 수렴 + toast). | ✅ 완료 |
| 4 | **서버 권위 락(원인2)**: presence 파생 락 폐기(`computePresence`/`nextClaimAt` 삭제). `editor_*` row + `board_claim_editor`(heartbeat 7s)/`handoff`/`release`로 단일 편집자 보장. lease 20s + reeval 4s(crash 회복). board_save_drafts self-claim이라 Phase 3과 배포 데드존 없음. UX: 접속 즉시 자동 편집자 → "첫 편집 시 점유". | ✅ 완료 |

## 코트 배정(matches) 동기화 v1 (2026-06-22, `20260622130000`/`20260622140000`)

board_drafts(팀 편성)는 위 v2로 수렴했으나 **matches(코트 배정)는 broadcast 단일 경로 의존**이라 같은 부류의 미동기화가 남아 있었다(근본 원인 검증 H1~H5). board_drafts 패턴을 matches 로 확장한다.

| Phase | 내용 | 상태 |
|---|---|---|
| A-1 | **단조 우산 신설**: `sessions.match_state_version` 컬럼 + 모든 매치 RPC(`assign_match`/`complete_match`/`set_match_roster`)가 같은 트랜잭션에서 ++. matches 를 publication 에 넣지 않고 sessions row 신호만으로 catch-up(부하 회피). | ✅ 완료 |
| A-2 | **로스터 RPC 원자화(H3)**: 직접 UPDATE `dbSetMatchRoster` → `set_match_roster` RPC(matches+session_players+version 단일 트랜잭션) + `match_roster_updated` broadcast. 이전엔 "동기화 안 함"이라 편집자만 보였음. | ✅ 완료 |
| A-3 | **version 갭 catch-up(H1/H2/H4/H5)**: `onSessionRowUpdate`/`onResync` 가 `match_state_version` 갭 감지 시 `refetchMatches`(matches 권위 SELECT)로 코트 재구성. broadcast 유실/역전·"선수는 playing인데 코트 빔"·재연결 공백 모두 수렴. broadcast 는 즉시성 전용. | ✅ 완료 |
| B | **단일 스냅샷 통합(`20260622140000`)**: `load_session_state` RPC 로 board_drafts+matches+버전+락을 단일 트랜잭션 스냅샷으로 반환 → `resyncFromServer` 가 두 권위를 "같은 시점"으로 수렴(시점차 제거). `dbLoadSessionRow`→`dbLoadSessionState` 통합. | ✅ 완료 |

> 클라 추천/랭킹/페어 계산은 서버로 옮기지 않는다(무겁고 잦은 순수 계산 → 분산 클라 유지). 서버 이전은 "가벼운 검증/원자적 다중행 변경/권위 재조회"에 한정.


## 운영진 교대 필수 조건 (2026-09-20)

참가해 도착이 확인된 운영진 중 최소 한 명은 경기 밖에 남아야 한다. 휴식 중인 운영진은
경기 밖 인원으로 인정하며, 콕 체크를 사용하는 세션에서 미확인 등록자는 인정하지 않는다.
마지막 운영진이 포함된 팀은 대체 팀 유무와 관계없이 교대까지 대기한다. 예외 시작은 제공하지 않는다.

`20260920020000_require_admin_match_coverage.sql`은 기존 예외 인자를 무시하고, `matches`의
경기 시작·선수 교체를 세션 행 잠금 안에서 검사한다. 이전 경기 시작 RPC와 직접 쓰기도
같은 검사를 거친다. 진행 중 운영진과 대기 운영진의 맞교대, 경기 종료는 허용한다.
이미 운영진이 모두 경기 중이거나 참석하지 않은 경우 일반 회원의 경기를 막지는 않는다.

## 운영진 동시 편집 (실험, 2026-10-12, `20261012010000`)

세션 단위 플래그 `sessions.board_multi_editor`(기본 false). **false 인 세션은 서버·클라 모두 이전과 같은 경로**(단일 편집자 sticky 락)다.
각 함수는 맨 앞에서 `board_multi_editor_enabled(p_session_id)`(stable · security definer)를 보고 갈라지며, OFF 쪽 본문은 기준 정의 그대로다.

| 함수 | ON 세션 동작 |
|---|---|
| `board_assert_editor` | 운영진(`is_admin`)만 확인. self-claim UPDATE 없음 |
| `board_save_drafts` | `board_drafts_version` CAS 만(편집자 조건 없음, editor_* 미갱신). UPDATE 에 `board_multi_editor` 를 다시 걸어 잠금 대기 중 꺼졌으면 0행 |
| `board_claim/takeover/handoff_editor` | no-op(0행). 구버전 PWA 가 불러도 편집자가 생기지 않는다 |
| `sessions_bump_sync_version` | 비교 컬럼에 `board_multi_editor` 추가 → 토글이 sync bump·힌트 broadcast |
| `load_session_state` | 스냅샷에 `board_multi_editor` 키 추가(구클라는 무시) |
| `_member_party_snapshot` · `member_party_hold` · `member_party_finish` | 운영진 계정의 누름·확정을 편집자 것으로 보고 제외 |

- 머지는 서버가 아니라 클라(`src/lib/board/mergeDrafts.ts`, 선수 배치 단위 3-way)가 한다. 서버는 CAS 만 본다 — 충돌 시 클라가 `load_session_state` 로 원인을 가린다(플래그 꺼짐 / 버전 그대로=CAS 아님 / 그 외=rebase-retry 최대 3회).
- 실시간 드래그는 DB 를 거치지 않는 broadcast 채널 `board-drag:{sessionId}`(운영진 && ON 일 때만, 보드 권위 아님).

**경기 RPC 가드**(`20261012000000`, 플래그와 무관 — 이 파일만 따로 되돌릴 수 있게 분리): `assign_match`=sessions `FOR UPDATE`(진행 세션만) · 4인 non-null·distinct(`four distinct players required`) · 같은 세션 진행 경기 중복 거부(`players already playing`) · 선수 UPDATE 에 `session_id` 고정 + `status <> 'playing'` + ROW_COUNT=4(`players not ready`, 휴식·콕 미확인은 허용 유지). `complete_match`=session 고정 + 선수 갱신은 matches 의 실제 로스터. `set_match_roster`=sessions 잠금 + removed/added 를 서버가 계산(클라 배열 무시, 시그니처 유지). `board_assert_editor` 의 `p_client_id IS NULL` 분기에도 운영진 검사. 배포 시 진행 세션의 '진행 경기 없는 playing' 행(옛 완료 경로의 어긋남)을 1회 `waiting` 으로 정리한다. 클라 토스트 매핑은 `actions.ts` `matchGuardMessage`.

**롤백 절차**
1. 토글 OFF(`admin_set_board_multi_editor(id, false)`) — 즉시 기존 동작. 대부분 여기서 끝난다.
2. 필요하면 클라이언트 revert 배포(신규 경로는 전부 `multiEditor` 조건 뒤라 OFF 에서는 무해).
3. DB 까지 되돌릴 때 `supabase/rollback/20261012010000_board_multi_editor_flag_down.sql` 을 SQL 로 실행(db push 대상 아님). 켜진 세션을 끄고, 함수를 OFF 본문으로 복원하고, 토글 RPC·헬퍼·컬럼을 지운다. **`board_assert_editor` 는 `20260717000000` 이 아니라 `20261012000000` 가드 버전이 기준**이다(가드 마이그레이션은 유지).

