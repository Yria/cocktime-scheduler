import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { startSessionFromSchedule } from "../lib/supabase/schedule";
import type { CarpoolRole } from "../lib/supabase/types";
import type { Gender, PlayerSkills } from "../types";
import { appActions, useAppStore } from "../store/appStore";
import { authActions, useAuthStore } from "../store/authStore";
import {
	shouldShowInstallPrompt,
	useInstallPromptStore,
} from "../store/installPromptStore";
import { scheduleActions, useScheduleStore } from "../store/scheduleStore";
import { waitPointActions, useWaitPointStore } from "../store/waitPointStore";
import { openDelayActions, useOpenDelayStore } from "../store/openDelayStore";
import { MATCH_RESULT_ENABLED } from "../lib/rating/featureFlag";
import { ratingActions } from "../store/ratingStore";
import { latePoolCutoffMs } from "../lib/schedule/latePool";
import { isNewbieNowKST } from "../lib/schedule/waitStatus";
import {
	OPEN_DELAY_NOTICE_PATH,
	activeDelay,
	delayedUntilMsForError,
	fmtDelayHM,
	isDelayedSession,
	isOpDelayScope,
	pendingRevealAtMs,
} from "../lib/schedule/openDelay";
import { buildPlaceMapTarget } from "../lib/kakaoMap";
import AppScreen from "./common/AppScreen";
import HeaderMenu from "./common/HeaderMenu";
import InstallPromptToast from "./common/InstallPromptToast";
import NotificationBell from "./common/NotificationBell";
import NoticeBanner from "./notice/NoticeBanner";
import ProfileSetup from "./ProfileSetup";
import ScheduleCard from "./schedule/ScheduleCard";
import OpenDelayBanner from "./schedule/OpenDelayBanner";
import EmptyState from "./shared/EmptyState";
import HeaderTicketBadge from "./vfx/HeaderTicketBadge";
import Spinner from "./shared/Spinner";
import EmailPasswordLogin from "./auth/EmailPasswordLogin";

interface Props {
	onStart: () => void;
}

/** @param delayedUntilMs join_delayed 일 때 신청이 열리는 시각(모르면 null). */
function joinErrorMsg(e?: string, delayedUntilMs: number | null = null): string {
	// 늦은 취소·노쇼 지연(공개 뒤 1시간) — 아래 일반 'not open' 계열보다 먼저 본다.
	if (e?.includes("join_delayed"))
		return `늦은 취소·노쇼 기록이 있어 이번 공개 회차는 ${
			delayedUntilMs != null ? fmtDelayHM(delayedUntilMs) : "공개 1시간 뒤"
		}부터 신청할 수 있어요`;
	if (e?.includes("already joined")) return "이미 신청했습니다";
	if (e?.includes("not open yet")) return "아직 신청 기간이 아닙니다";
	if (e?.includes("session ended")) return "이미 종료된 일정입니다";
	if (e?.includes("not open")) return "모집 중이 아닙니다";
	if (e?.includes("not authenticated")) return "로그인이 필요합니다";
	// 탈퇴(본인 비활성)·운영진 정지 상태 — 재활성화 전엔 신청할 수 없다(join_session 게이트).
	if (e?.includes("member inactive"))
		return "탈퇴 상태예요. 운영진에게 복구를 요청해 주세요";
	// 우선참여권(대기 포인트) — 서버가 전액 롤백했으므로 포인트는 1점도 깎이지 않은 상태다.
	if (e?.includes("ticket_session_cap"))
		return "이 회차의 우선참여권 자리가 방금 찼어요. 대기로 신청해 주세요";
	if (e?.includes("ticket_insufficient"))
		return "포인트가 부족해요. 우선참여권은 7포인트가 필요합니다(포인트 적립은 중단됐어요)";
	return "신청에 실패했습니다";
}

function startErrorMsg(e?: string): string {
	if (e?.includes("profile incomplete"))
		return "성별 미입력 참석자가 있어 시작할 수 없습니다";
	if (e?.includes("session ended")) return "이미 종료된 일정입니다";
	if (e?.includes("not open")) return "이미 시작되었거나 모집 중이 아닙니다";
	if (e?.includes("forbidden")) return "운영진만 시작할 수 있습니다";
	return "세션 시작에 실패했습니다";
}

function guestErrorMsg(e?: string): string {
	if (e?.includes("guest name required")) return "게스트 이름을 입력해 주세요";
	if (e?.includes("guest gender required")) return "게스트 성별을 선택해 주세요";
	// 동명 회원이 있으면 게스트로 신청 불가 — 회원 본인이 직접 참석 신청하도록 안내.
	if (e?.includes("name_is_member"))
		return "이미 같은 이름의 회원이 있어요. 회원 본인이 직접 참석 신청하도록 안내해 주세요";
	if (e?.includes("must join first")) return "먼저 본인 참석 신청을 해주세요";
	// 같은 게스트를 두 번 넣으려는 경우 — 게스트 행을 재사용하게 되면서(20260819030000)
	// 같은 세션 동명 중복이 서버에서 막힌다. 누가 이미 넣었을 수 있어 명단을 보라고 안내한다.
	if (e?.includes("guest_already_joined"))
		return "이미 이 일정에 신청한 게스트예요. 참석 명단을 확인해 주세요";
	// 같은 이름·성별 게스트를 다른 회원이 먼저 신청한 경우. 그 행은 초대자만 취소할 수 있어
	// 진짜 동명이인이면 여기서 막히므로, 이름을 구분해 달라고 길을 알려준다.
	if (e?.includes("guest_taken_by_other"))
		return "다른 회원이 같은 이름의 게스트를 이미 신청했어요. 동명이인이면 이름을 구분해서 신청해 주세요";
	if (e?.includes("session ended")) return "이미 종료된 일정입니다";
	if (e?.includes("not open yet")) return "아직 신청 기간이 아닙니다";
	if (e?.includes("not open")) return "모집 중이 아닙니다";
	if (e?.includes("not authenticated")) return "로그인이 필요합니다";
	return "게스트 신청에 실패했습니다";
}

function lateErrorMsg(e?: string): string {
	if (e?.includes("session ended")) return "이미 종료된 일정입니다";
	if (e?.includes("not attending")) return "참석 신청 후 이용할 수 있습니다";
	if (e?.includes("not authenticated")) return "로그인이 필요합니다";
	return "늦참 신청에 실패했습니다";
}

export default function Home({ onStart }: Props) {
	const navigate = useNavigate();
	const authReady = useAuthStore((s) => s.ready);
	const authUser = useAuthStore((s) => s.user);
	const isAdmin = useAuthStore((s) => s.isAdmin);
	const memberId = useAuthStore((s) => s.memberId);
	// 우선참여권 보유 여부 — 헤더 가운데 배지와 참석 카드 힌트가 함께 쓴다.
	const pointStatus = useWaitPointStore((s) => s.status);
	const ticketSpending = useWaitPointStore((s) => s.spending);
	// 사용 왕복 중에는 배지를 감춘다 — 이미 쓴 티켓이 계속 반짝여 이중 사용을 유도하지 않게.
	const showTicketBadge = Boolean(pointStatus?.hasTicket) && !ticketSpending;
	const myGender = useAuthStore((s) => s.myGender);
	const myBirthYear = useAuthStore((s) => s.myBirthYear);
	const myResidence = useAuthStore((s) => s.myResidence);
	const myMembershipStartedAt = useAuthStore((s) => s.myMembershipStartedAt);
	const myCreatedAt = useAuthStore((s) => s.myCreatedAt);
	const sessionMeta = useAppStore((s) => s.sessionMeta);
	// 늦은 취소·노쇼 지연 상태 — 일정 목록과 같은 때(scheduleActions.load) 함께 받는다.
	const openDelayStatus = useOpenDelayStore((s) => s.status);
	const schedules = useScheduleStore((s) => s.schedules);
	const places = useScheduleStore((s) => s.places);
	const attendances = useScheduleStore((s) => s.attendances);
	const scheduleLoading = useScheduleStore((s) => s.loading);
	const scheduleLoadFailed = useScheduleStore((s) => s.loadFailed);
	// PWA 설치 유도 토스트 노출 여부(스토어 구독 — dismiss/설치 시 재계산).
	const installState = useInstallPromptStore();

	const [authBusy, setAuthBusy] = useState(false);
	const [emailAuthBusy, setEmailAuthBusy] = useState(false);
	// 처리 중인 회차들. 한 칸(busyId)만 두면 A 를 누른 뒤 B 를 누를 때 A 가 끝나면서 B 의 처리 중 표시까지
	// 풀려, 다시 누른 B 가 아무 반응 없이 무시됐다(같은 회차 요청 중복 방지에 걸림). 회차별로 둔다.
	const [busyIds, setBusyIds] = useState<ReadonlySet<number>>(() => new Set());
	const setBusy = useCallback((sessionId: number, on: boolean) => {
		setBusyIds((prev) => {
			if (prev.has(sessionId) === on) return prev;
			const next = new Set(prev);
			if (on) next.add(sessionId);
			else next.delete(sessionId);
			return next;
		});
	}, []);

	// 시작 시각 도달을 감지해 '진행 하이라이트'를 켜기 위한 시계(30초 tick)
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(id);
	}, []);

	// 늦은 취소·노쇼 지연 중이면 풀리는 시각(19:00)에 정확히 한 번 더 시계를 돌린다. 30초 틱만 기다리면
	// 이미 1시간 늦게 시작하는 사람이 최대 30초를 더 잃는다(서버는 19:00 정각부터 받아 준다).
	const delay = activeDelay(openDelayStatus, now);
	const delayUntilMs = delay?.untilMs ?? null;
	useEffect(() => {
		if (delayUntilMs == null) return;
		const wait = delayUntilMs - Date.now();
		if (wait <= 0) return;
		const t = setTimeout(() => setNow(Date.now()), wait + 250);
		return () => clearTimeout(t);
	}, [delayUntilMs]);

	// 공개(18:00) 순간에도 시계를 한 번 더 돌린다 — 30초 틱만 기다리면 18:00 부터 최대 30초 동안 새로 열린
	// 회차가 활성 [참석하기]로 보여 헛탭(서버 거절)을 부른다. 받아 둔 next 는 18:00:00 에, 공개 직후 새로 받은
	// current 가 멈춘 시계보다 앞서 있으면 곧바로 돈다. now 도 의존성이라 타이머가 조금 일찍 깨도 다시 건다.
	const pendingRevealMs = pendingRevealAtMs(openDelayStatus, now);
	useEffect(() => {
		if (pendingRevealMs == null) return;
		const t = setTimeout(
			() => setNow(Date.now()),
			Math.max(0, pendingRevealMs - Date.now()) + 50,
		);
		return () => clearTimeout(t);
	}, [pendingRevealMs, now]);

	// 즉석 세션용 회원 명단 로드(로그인 후 백그라운드) + 일정 로드
	useEffect(() => {
		if (authUser) {
			void scheduleActions.load().then(() => appActions.checkActiveSession());
			void appActions.fetchPlayers().catch(() => {});
			// 대기 포인트 잔액 — 헤더 배지와 참석 카드 힌트가 쓴다. 진입 1회만(폴링·구독 없음).
			void waitPointActions.loadStatus();
			// (늦은 취소·노쇼 지연 상태는 scheduleActions.load 가 함께 받는다.)
		} else {
			waitPointActions.reset();
			openDelayActions.reset();
		}
	}, [authUser]);

	// 내 ELO 점수 — 메뉴 헤더의 등급 테두리가 쓴다. 회원 id 가 정해진 뒤 진입 1회만(폴링·구독 없음,
	// docs/MATCH_RESULT_ELO_SPEC.md §3.2). 회원이 바뀌거나 로그아웃이면 남의 점수가 남지 않게 비운다.
	useEffect(() => {
		// 승패 기록이 꺼져 있으면 등급을 그리지 않으니 읽지 않는다(앱 진입마다 RPC 1회 절약).
		if (memberId && MATCH_RESULT_ENABLED) void ratingActions.loadMy();
		else ratingActions.reset();
	}, [memberId]);

	const handleKakaoLogin = useCallback(async () => {
		setAuthBusy(true);
		try {
			await authActions.signInWithKakao();
		} catch {
			setAuthBusy(false);
		}
	}, []);

	const handleJoin = useCallback(
		async (sessionId: number, useTicket = false) => {
			setBusy(sessionId, true);
			const res = await scheduleActions.join(sessionId, useTicket);
			setBusy(sessionId, false);
			if (!res.ok)
				alert(
					joinErrorMsg(
						res.error,
						delayedUntilMsForError(useOpenDelayStore.getState().status, Date.now()),
					),
				);
		},
		[setBusy],
	);

	const handleCancel = useCallback(async (sessionId: number) => {
		setBusy(sessionId, true);
		await scheduleActions.cancel(sessionId);
		setBusy(sessionId, false);
	}, [setBusy]);

	const handleStartSession = useCallback(
		async (sessionId: number) => {
			setBusy(sessionId, true);
			const res = await startSessionFromSchedule(sessionId);
			if (!res.ok) {
				setBusy(sessionId, false);
				alert(startErrorMsg(res.error));
				return;
			}
			// is_active=true → 활성 세션 로드 후 보드로 이동
			await appActions.checkActiveSession();
			setBusy(sessionId, false);
			navigate("/session");
		},
		[navigate, setBusy],
	);

	const handleSetCarpool = useCallback(
		async (sessionId: number, role: CarpoolRole) => {
			await scheduleActions.setCarpool(sessionId, role);
		},
		[],
	);

	// 정모 식사(회식) 참여 — 본인 / 내가 데려온 게스트. 카풀과 같이 실패는 스토어가 롤백만 한다.
	const handleSetMeal = useCallback(
		async (sessionId: number, joining: boolean) => {
			await scheduleActions.setMeal(sessionId, joining);
		},
		[],
	);

	const handleSetGuestMeal = useCallback(
		async (sessionId: number, guestMemberId: string, joining: boolean) => {
			await scheduleActions.setGuestMeal(sessionId, guestMemberId, joining);
		},
		[],
	);

	const handleSetLate = useCallback((sessionId: number, minutes: number) => {
		scheduleActions.setLate(sessionId, minutes);
	}, []);

	const handleApplyLatePool = useCallback(
		async (sessionId: number, minutes: number) => {
			const res = await scheduleActions.applyLateTransition(sessionId, minutes);
			// 서버 원문 에러를 친절 메시지로 변환(참석/게스트와 동일 기준).
			return res.ok ? res : { ok: false, error: lateErrorMsg(res.error) };
		},
		[],
	);

	const handleAddGuest = useCallback(
		async (
			sessionId: number,
			guest: { name: string; gender: Gender; skills: PlayerSkills },
		) => {
			const res = await scheduleActions.addGuest(sessionId, guest);
			// 서버 원문 에러를 친절 메시지로 변환(참석/경기시작과 동일 기준). 종료 일정은 "이미 종료된 일정입니다".
			return res.ok ? res : { ok: false, error: guestErrorMsg(res.error) };
		},
		[],
	);

	const handleCancelGuest = useCallback(
		async (sessionId: number, guestMemberId: string) => {
			setBusy(sessionId, true);
			await scheduleActions.cancelGuest(sessionId, guestMemberId);
			setBusy(sessionId, false);
		},
		[setBusy],
	);

	// ── 초기 로딩 ──
	if (!authReady) {
		return (
			<div className="app-shell-minh flex items-center justify-center bg-[#fafbff] dark:bg-[#0f172a]">
				<Spinner size={18} />
			</div>
		);
	}

	// ── 비로그인: 로그인 화면 ──
	if (!authUser) {
		return (
			<div
				className="app-shell-minh flex flex-col items-center justify-center bg-[#fafbff] dark:bg-[#0f172a]"
				style={{
					padding: "1.5rem",
					paddingTop: "max(1.5rem, env(safe-area-inset-top))",
					paddingLeft: "max(1.5rem, env(safe-area-inset-left))",
					paddingRight: "max(1.5rem, env(safe-area-inset-right))",
					paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))",
				}}
			>
				<div className="app-card flex flex-col gap-5 items-center">
					<img
						src="logo.png"
						className="w-48 max-w-[80%] h-auto object-contain drop-shadow-[0_4px_12px_rgba(11,132,255,0.15)] dark:[filter:brightness(0)_invert(1)]"
						alt="콕타임 배드민턴 클럽"
					/>
					<button
						type="button"
						onClick={handleKakaoLogin}
						disabled={authBusy || emailAuthBusy}
						style={{
							width: "100%",
							padding: "15px",
							borderRadius: 12,
							fontSize: 16,
							fontWeight: 700,
							color: "#191600",
							background: "#FEE500",
							border: "none",
							cursor: authBusy || emailAuthBusy ? "not-allowed" : "pointer",
							opacity: authBusy || emailAuthBusy ? 0.6 : 1,
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							gap: 8,
						}}
					>
						{/* 카카오 말풍선 심볼 */}
						<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
							<path
								fill="#191600"
								d="M12 3.5c-5.06 0-9.16 3.24-9.16 7.24 0 2.59 1.72 4.86 4.3 6.13-.19.69-.68 2.48-.78 2.86-.12.47.17.46.36.34.15-.1 2.39-1.62 3.36-2.28.62.09 1.26.13 1.92.13 5.06 0 9.16-3.24 9.16-7.24S17.06 3.5 12 3.5z"
							/>
						</svg>
						{authBusy ? "이동 중…" : "카카오로 로그인"}
					</button>
					<div className="w-full flex items-center gap-3 text-xs text-muted" aria-hidden="true">
						<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
						또는
						<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
					</div>
					<EmailPasswordLogin disabled={authBusy} onBusyChange={setEmailAuthBusy} />
				</div>
			</div>
		);
	}

	// ── 로그인: 일정 목록 ──
	const placeName = (id: number | null) =>
		id == null ? null : (places.find((p) => p.id === id)?.name ?? null);
	// 모임 장소 → 지도 열기 타깃(웹+앱 스킴). 있으면 장소명 탭 시 카카오맵(모바일=네이티브 앱) 열림.
	const placeMapTarget = (id: number | null) =>
		id == null ? null : buildPlaceMapTarget(places.find((p) => p.id === id) ?? null);

	// PWA 설치 유도 토스트 — 프로필 완성 + 노출 조건 충족일 때만(정보 수정은 /me 화면으로 옮겨 겹칠 모달이 없다).
	// (하단 고정 토스트가 마지막 버튼을 가리지 않도록 스크롤 콘텐츠 끝에 스페이서도 같은 조건으로 넣는다.)
	const profileComplete =
		!!memberId && myGender != null && myBirthYear != null && !!myResidence;
	const showInstallToast =
		profileComplete && shouldShowInstallPrompt(installState);

	// 내가 신규회원 2주 유예 중인가 — 참석/늦참 재확인 문구에 "만석이어도 접수될 수 있다"를 덧붙인다.
	// (진입 안내 다이얼로그 자체는 App 의 NewbieFreepassAlert 가 담당한다.)
	const inNewbieGrace = isNewbieNowKST(myMembershipStartedAt, myCreatedAt);

	// 종료된 일정 숨김: 종료 시각이 지난 open 일정은 참석 불가 + 미노출(서버 join 가드와 동일 기준).
	// active(진행중)는 종료 시각과 무관하게 유지 — 운영 중인 세션을 목록에서 지우지 않는다.
	const isPastSchedule = (s: (typeof schedules)[number]) =>
		s.status === "open" && s.ends_at != null && Date.parse(s.ends_at) <= now;
	const visibleSchedules = schedules.filter((s) => !isPastSchedule(s));

	// 진행 하이라이트: 시작 시각이 지난 open 일정. 분리해 맨 위로 올리고 하이라이트한다.
	// (요청: 시작 이후 계속 유지 — 종료 시각 전까지. 시작 전이면 세션시작 버튼도 숨김)
	const isLiveSchedule = (s: (typeof schedules)[number]) =>
		s.status === "open" &&
		s.scheduled_at != null &&
		Date.parse(s.scheduled_at) <= now;
	const liveSchedules = visibleSchedules.filter(isLiveSchedule);
	const restSchedules = visibleSchedules.filter((s) => !isLiveSchedule(s));
	const orderedSchedules = [...liveSchedules, ...restSchedules];
	const liveIds = new Set(liveSchedules.map((s) => s.id));

	// 세션 시작 버튼 노출: 하이라이트(isLive)와 별개로 시작 10분 전부터 허용.
	const START_LEAD_MS = 10 * 60 * 1000;
	const canStartSchedule = (s: (typeof schedules)[number]) =>
		s.status === "open" &&
		s.scheduled_at != null &&
		Date.parse(s.scheduled_at) - START_LEAD_MS <= now;
	const canStartIds = new Set(
		visibleSchedules.filter(canStartSchedule).map((s) => s.id),
	);

	// 참여 가능(참석하기 노출): 모집중(open) 또는 진행중(active)이고 종료 전. 서버 join 가드와 동일 기준.
	// → '경기 시작'으로 active 가 돼도 종료(ends_at) 전까진 늦참 입장 가능.
	const canJoinSchedule = (s: (typeof schedules)[number]) =>
		(s.status === "open" || s.status === "active") &&
		(s.ends_at == null || Date.parse(s.ends_at) > now);
	const joinableIds = new Set(
		visibleSchedules.filter(canJoinSchedule).map((s) => s.id),
	);
	// 완전 늦참: 예정 시간의 2/3 지점(정원 외 늦참 경계)을 넘긴 시점. 이후 입장 시 확인 다이얼로그.
	const lateJoinSchedule = (s: (typeof schedules)[number]) => {
		const cutoff = latePoolCutoffMs(s.scheduled_at, s.ends_at);
		return cutoff != null && now >= cutoff;
	};
	const lateJoinIds = new Set(
		visibleSchedules.filter(lateJoinSchedule).map((s) => s.id),
	);

	return (
		<>
		<AppScreen
			logo
			onRefresh={() => Promise.all([scheduleActions.load().then(() => appActions.checkActiveSession()), waitPointActions.loadStatus()]).then(() => {})}
			center={
				// 우선참여권 보유 시에만 뜨는 장식 배지(탭 액션 없음 — 내역은 '내 정보'에서 본다).
				// 헤더 가운데는 가장 비싼 자리라 "지금 쓸 수 있다"는 단 하나의 사실에만 내준다.
				// 티켓 자체는 정적이고 움직이는 것은 뒤의 VFX 레이어뿐이다(TicketVfx 불변식).
				showTicketBadge ? <HeaderTicketBadge /> : undefined
			}
			right={
				// 아이콘 버튼(40px·중앙정렬)은 글리프가 버튼 안쪽에 있어 거터선보다 들어온다.
				// 음수 마진으로 마지막 아이콘(⋮)의 우측을 본문 우측 거터선에 맞춘다(좌측 로고와 대칭).
				<div className="flex items-center gap-0.5" style={{ marginRight: -18 }}>
					<NotificationBell />
					<HeaderMenu />
				</div>
			}
		>
			<div className="app-card flex flex-col gap-4">
				{/* 클럽 공지 배너 — 가장 최신 공지 1건을 홈 맨 위에 늘 띄운다(닫기 없음, 공지가 없으면 안 그린다).
				    나에게만 뜨는 늦은 취소·노쇼 안내보다 위 — 공지(규칙)를 먼저 보고 내 상태를 보게 한다. */}
				<NoticeBanner />

				{/* 진행 중 세션 입장(수동) — 자동참여 폐지 후 라이브 보드로 들어가는 입구.
				    sessionMeta는 마운트/포그라운드 복귀/새로고침 시 checkActiveSession이 세팅. */}
				{sessionMeta && (
					<button
						type="button"
						onClick={() => navigate("/session")}
						className="btn-solid-blue text-[15px]"
					>
						진행 중 세션 입장
					</button>
				)}

				{/* 내 늦은 취소·노쇼 안내 — 지금 신청이 늦게 열리는 중이거나 다음 공개에 반영될 기록이 있을 때만. */}
				<OpenDelayBanner nowMs={now} />

				{/* 일정 섹션 헤더 — minHeight로 '일정 관리' 버튼 유무(운영진/일반)에 따른 높이차 제거 */}
				<div className="flex items-center justify-between mt-1 min-h-[32px]">
					<h2 className="text-strong" style={{ fontSize: 18, fontWeight: 800 }}>
						일정
					</h2>
					{isAdmin && (
						<button
							type="button"
							onClick={() => navigate("/schedule")}
							className="btn-tint-blue"
						>
							일정 관리
						</button>
					)}
				</div>

				{/* 일정 목록 */}
				{scheduleLoading && schedules.length === 0 ? (
					<EmptyState loading spinnerSize={16} style={{ padding: "32px 0" }} />
				) : visibleSchedules.length === 0 && scheduleLoadFailed ? (
					<EmptyState style={{ fontSize: 14, padding: "32px 0" }}>
						일정을 불러오지 못했어요. 잠시 뒤 자동으로 다시 시도하고, 당겨서 새로고침해도 됩니다.
					</EmptyState>
				) : visibleSchedules.length === 0 ? (
					<EmptyState style={{ fontSize: 14, padding: "32px 0" }}>
						{isAdmin
							? "아직 일정이 없습니다. '일정 추가'로 만들어보세요."
							: "예정된 일정이 없습니다."}
					</EmptyState>
				) : (
					<div className="flex flex-col gap-2.5">
						{orderedSchedules.map((s) => (
							<ScheduleCard
								key={s.id}
								session={s}
								placeName={placeName(s.place_id)}
								placeMapTarget={placeMapTarget(s.place_id)}
								attendances={attendances.filter((a) => a.session_id === s.id)}
								memberId={memberId}
								isAdmin={isAdmin}
								isLive={liveIds.has(s.id)}
								canStart={canStartIds.has(s.id)}
								joinable={joinableIds.has(s.id)}
								lateJoin={lateJoinIds.has(s.id)}
								busy={busyIds.has(s.id)}
								myNewbieGrace={inNewbieGrace}
								onJoin={(useTicket) => handleJoin(s.id, useTicket)}
								onCancel={() => handleCancel(s.id)}
								onStartSession={() => handleStartSession(s.id)}
								onSetCarpool={(role) => handleSetCarpool(s.id, role)}
								onSetMeal={(joining) => handleSetMeal(s.id, joining)}
								onSetGuestMeal={(gid, joining) =>
									handleSetGuestMeal(s.id, gid, joining)
								}
							onSetLate={(minutes) => handleSetLate(s.id, minutes)}
								onApplyLatePool={(minutes) => handleApplyLatePool(s.id, minutes)}
								onAddGuest={(guest) => handleAddGuest(s.id, guest)}
								onCancelGuest={(gid) => handleCancelGuest(s.id, gid)}
								onOpenNotice={() => navigate(`/notice/${s.id}`)}
								joinDelayedUntilMs={
									delay && isDelayedSession(s, places, delay) ? delay.untilMs : null
								}
								openDelayScope={isOpDelayScope(s, places)}
								onOpenDelayInfo={() => navigate(OPEN_DELAY_NOTICE_PATH)}
							/>
						))}
					</div>
				)}

				{/* 운영진: 즉석 세션 시작 */}
				{isAdmin && (
					<button
						type="button"
						onClick={onStart}
						className="text-muted border border-dashed border-[rgba(0,0,0,0.12)] dark:border-[rgba(255,255,255,0.15)]"
						style={{
							width: "100%",
							padding: "12px",
							borderRadius: 12,
							fontSize: 14,
							fontWeight: 600,
							background: "none",
							cursor: "pointer",
							marginTop: 4,
						}}
					>
						즉석 세션 시작
					</button>
				)}

				{/* 매치 로그 */}
				<button
					type="button"
					onClick={() => navigate("/logs")}
					className="text-faint"
					style={{
						background: "none",
						border: "none",
						fontSize: 13,
						fontWeight: 500,
						cursor: "pointer",
						padding: "4px 0",
						alignSelf: "center",
					}}
				>
					매치 로그 보기
				</button>

				{/* 설치 유도 토스트가 하단 고정으로 뜰 때, 마지막 버튼이 토스트에 가려 눌리지 않도록 여백 확보 */}
				{showInstallToast && <div aria-hidden style={{ height: 92 }} />}
			</div>
		</AppScreen>

			{/* 프로필 모달(고정 오버레이) — 셸 밖에 두어 pull-to-refresh transform 영향 차단 */}
			{!!memberId &&
				(myGender == null || myBirthYear == null || !myResidence) && (
					<ProfileSetup />
				)}

			{/* PWA 홈 화면 설치 유도 토스트 — 프로필 완성일 때만(가입 모달 위 겹침 방지). */}
			{showInstallToast && <InstallPromptToast />}
		</>
	);
}
