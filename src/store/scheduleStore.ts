import { create } from "zustand";
import { setCarpoolGroups } from "../lib/supabase/carpool";
import {
	addGuestAttendance,
	adminCancelAttendance,
	cancelAttendance,
	cancelGuestAttendance,
	fetchAttendances,
	fetchPlaces,
	fetchSchedules,
	joinSession,
	setCarpoolRole,
	setLateMinutes,
	setMealJoining,
	syncOccurrences,
} from "../lib/supabase/schedule";
import { dbEndSession } from "../lib/supabase/actions";
import { waitPointActions } from "./waitPointStore";
import { openDelayActions } from "./openDelayStore";
import type { Gender, PlayerSkills } from "../types";
import type {
	AttendanceRow,
	CarpoolGroups,
	CarpoolRole,
	PlaceRow,
	SessionRow,
} from "../lib/supabase/types";
import { useAuthStore } from "./authStore";

interface ScheduleState {
	schedules: SessionRow[];
	places: PlaceRow[];
	attendances: AttendanceRow[];
	loading: boolean;
	loaded: boolean;
	/** 마지막 목록 조회가 실패했다(이전 목록은 그대로 둔다). */
	loadFailed: boolean;
}

export const useScheduleStore = create<ScheduleState>(() => ({
	schedules: [],
	places: [],
	attendances: [],
	loading: false,
	loaded: false,
	loadFailed: false,
}));

/** active 자동 종료 유예: 예정 종료(ends_at)를 넘겨 진행되는 세션을 조기 종료하지 않도록 1시간 여유. */
const ACTIVE_CLOSE_GRACE_MS = 60 * 60 * 1000;

/** 운영진이 일정 목록에 진입하면, 예정 종료(ends_at) + 유예(1h)가 지난 진행중(active) 세션을
 *  서버에 종료 요청한다. active 는 자동 종료 대상이 아니라(수동 종료/다음 세션 시작 때만
 *  닫힘) ends_at 이 지나도 "진행중"으로 목록에 남는데, cron 없이 운영진 로드 시점에 정리한다.
 *  - isAdmin 게이팅: 일반 회원 접속으로는 닫지 않는다(종료 권한은 운영진).
 *  - 종료분은 로컬 배열에서도 제거해 즉시 목록에서 사라지게 한다(fetchSchedules 는 open/active 만 반환). */
async function closeEndedActiveIfAdmin(
	schedules: SessionRow[],
): Promise<SessionRow[]> {
	if (!useAuthStore.getState().isAdmin) return schedules;
	const nowMs = Date.now();
	const stale = schedules.filter(
		(s) =>
			s.status === "active" &&
			s.ends_at != null &&
			Date.parse(s.ends_at) + ACTIVE_CLOSE_GRACE_MS <= nowMs,
	);
	if (stale.length === 0) return schedules;
	const ended = await Promise.all(stale.map((s) => dbEndSession(s.id)));
	const staleIds = new Set(stale.filter((_, i) => ended[i]).map((s) => s.id));
	return schedules.filter((s) => !staleIds.has(s.id));
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;
const MAX_AUTO_RETRY = 3;
/** 목록 조회 실패 뒤 자동 재시도 예약(최대 3회, 2~4초 지터 — 회원들이 같은 순간 다시 몰리지 않게).
 *  그 뒤로는 당겨서 새로고침·포그라운드 복귀가 다시 시도한다. */
function scheduleRetry() {
	if (retryTimer || retryCount >= MAX_AUTO_RETRY) return;
	retryCount += 1;
	retryTimer = setTimeout(() => {
		retryTimer = null;
		void scheduleActions.refreshList();
	}, 2000 + Math.random() * 2000);
}

async function reloadAttendances() {
	const ids = useScheduleStore.getState().schedules.map((s) => s.id);
	const attendances = await fetchAttendances(ids);
	// 실패하면 지금 보이는 참석 현황을 지우지 않는다 — 지우면 확정 배지가 사라지고 '참석하기'가 다시 떠서
	// 신청이 안 된 줄 알고 또 누르게 된다.
	if (attendances) useScheduleStore.setState({ attendances });
}

/** 내 참석 행(취소 제외) — 낙관적 업데이트 기준. */
function findMine(sessionId: number): AttendanceRow | undefined {
	const memberId = useAuthStore.getState().memberId;
	if (!memberId) return undefined;
	return useScheduleStore
		.getState()
		.attendances.find(
			(a) => a.session_id === sessionId && a.member_id === memberId,
		);
}

/** 참석 행 하나를 즉시 in-place 패치(화면 선반영). 본인/게스트 공용. */
function patchRow(
	sessionId: number,
	memberId: string,
	patch: Partial<AttendanceRow>,
) {
	useScheduleStore.setState((s) => ({
		attendances: s.attendances.map((a) =>
			a.session_id === sessionId && a.member_id === memberId
				? { ...a, ...patch }
				: a,
		),
	}));
}

/** 내 참석 행을 즉시 in-place 패치(화면 선반영). memberId 없으면 no-op. */
function patchMine(sessionId: number, patch: Partial<AttendanceRow>) {
	const memberId = useAuthStore.getState().memberId;
	if (!memberId) return;
	patchRow(sessionId, memberId, patch);
}

/** 특정 참석 행(게스트 포함) — 낙관적 업데이트 롤백 기준값 조회용. */
function findRow(
	sessionId: number,
	memberId: string,
): AttendanceRow | undefined {
	return useScheduleStore
		.getState()
		.attendances.find(
			(a) => a.session_id === sessionId && a.member_id === memberId,
		);
}

/** 늦참 슬라이더 세션별 디바운스 타이머(마지막 조작 후 500ms에 서버 전송). */
const lateSendTimers = new Map<number, ReturnType<typeof setTimeout>>();
const LATE_DEBOUNCE_MS = 500;

/** 세션별 늦참 쓰기 직렬화 체인 — 디바운스 전송과 8시 경계 전환(applyLateTransition)의 순서 역전 방지.
 *  둘이 동시 in-flight면 늦게 커밋된 RPC가 이기는데, 같은존 오프셋 전송이 전환 뒤에 도착하면
 *  풀 전환이 조용히 되돌려진다(status=late_pool → confirmed 복귀). 큐잉으로 신청 순서대로 커밋. */
const lateChains = new Map<number, Promise<unknown>>();
function enqueueLate<T>(sessionId: number, fn: () => Promise<T>): Promise<T> {
	const prev = lateChains.get(sessionId) ?? Promise.resolve();
	const next = prev.then(fn, fn); // 이전 결과/실패와 무관하게 순차 실행
	lateChains.set(
		sessionId,
		next.catch(() => {}),
	); // 체인 꼬리는 rejection 을 삼켜 다음 enqueue 를 막지 않게
	return next;
}

/** 회차별 진행 중인 신청 요청. */
const joinInFlight = new Set<number>();

async function joinOnce(sessionId: number, useTicket: boolean) {
	// spending 은 헤더 배지를 잠시 감추는 플래그다 — 어떤 경로로 빠져나가도 반드시 되돌린다.
	// 켠 채로 새면 티켓이 있는데도 배지가 영구히 사라져 "왜 없어졌지"가 된다.
	if (useTicket) waitPointActions.setSpending(true);
	let res: { ok: boolean; error?: string };
	try {
		res = await joinSession(sessionId, useTicket);
	} finally {
		if (useTicket) waitPointActions.setSpending(false);
	}
	if (res.ok) {
		await reloadAttendances();
		// 티켓을 안 썼어도 잔액이 바뀌었을 수 있다(서버가 프리패스로 처리했을 수도) — 한 번 맞춘다.
		void waitPointActions.loadStatus();
	} else if (res.error?.includes("join_delayed")) {
		// 늦은 취소·노쇼 지연에 걸렸다 — 화면이 몰랐던 것이니(상태 미수신·공개 순간) 다시 받아
		// 같은 주 다른 회차 버튼도 '19:00부터 신청'으로 잠근다. 간격 제한·공개 창 흩뿌림 없이 바로(force) —
		// 거절당한 몇 명만 부른다.
		void openDelayActions.load({ force: true });
	}
	return res;
}

export const scheduleActions = {
	async load() {
		useScheduleStore.setState({ loading: true });
		// 규칙→회차 동기화(sync)는 목록 조회를 기다리게 하지 않는다. 공개는 서버 크론이 맡으므로 목록은 바로
		// 받고, sync 가 실제로 돌았을 때만(10분 스로틀·공개 창 밖) 끝난 뒤 목록을 한 번 더 받아 지난 회차
		// 닫기·대체 공개 결과를 반영한다.
		void syncOccurrences().then((ran) => {
			if (ran) void scheduleActions.refreshList();
		});
		// 늦은 취소·노쇼 지연 상태도 목록과 같은 때 받는다 — 이 load 가 홈 진입·당겨서 새로고침·포그라운드
		// 복귀·알림 수신(일요일 18:00 공개 알림 포함)의 공통 지점이다. 스토어가 10분 간격 제한과 공개 창
		// 규칙(기록 없는 회원은 묻지 않음)을 건다. 목록 조회와 순서를 맞추지는 않는다. 실패는 조용히 무시된다.
		void openDelayActions.load();
		await scheduleActions.refreshList();
	},

	/** sync 없이 목록·장소·참석을 받아 반영한다(스피너는 켜지 않는다). */
	async refreshList() {
		const [fetched, places] = await Promise.all([
			fetchSchedules(),
			fetchPlaces(),
		]);
		if (!fetched) {
			// 조회 실패(서버가 잠깐 멈춤 등): 이전 목록을 유지하고 잠시 뒤 한 번 더 시도한다.
			useScheduleStore.setState((s) => ({
				loading: false,
				loadFailed: true,
				places: places.length ? places : s.places,
			}));
			scheduleRetry();
			return;
		}
		// 운영진 진입 시: 종료 시각(ends_at) 지난 진행중(active) 세션을 서버에 종료 요청 후 목록에서 제외
		const schedules = await closeEndedActiveIfAdmin(fetched);
		const attendances = await fetchAttendances(schedules.map((s) => s.id));
		if (!attendances) {
			// 목록은 새로 받고, 참석 현황은 이전 값을 지우지 않는다(다른 회차 것만 남지 않게 새 목록 기준으로 거른다).
			const ids = new Set(schedules.map((s) => s.id));
			useScheduleStore.setState((s) => ({
				schedules,
				places: places.length ? places : s.places,
				attendances: s.attendances.filter((a) => ids.has(a.session_id)),
				loading: false,
				loaded: true,
				loadFailed: true,
			}));
			scheduleRetry();
			return;
		}
		// 장소만 조회에 실패하면 fetchPlaces 가 [] 를 준다 — 그대로 덮으면 장소를 모르는 화면이 된다
		// (늦은 취소 안내가 장소를 보고 범위를 가른다). 실패 분기들처럼 이전 장소를 지킨다.
		useScheduleStore.setState((s) => ({
			schedules,
			places: places.length ? places : s.places,
			attendances,
			loading: false,
			loaded: true,
			loadFailed: false,
		}));
		retryCount = 0;
	},

	reloadAttendances,

	/** 참석 신청. useTicket=true 면 만석일 때 우선참여권(포인트 7점)을 써서 정원 외 자리로 확정한다. */
	async join(sessionId: number, useTicket = false) {
		// 같은 회차에 신청 요청이 이미 떠 있으면 두 번째는 보내지 않는다(연타·다른 버튼 경로).
		//   결과 처리(재조회·에러 안내)는 먼저 떠난 요청이 맡는다.
		if (joinInFlight.has(sessionId)) return { ok: true };
		joinInFlight.add(sessionId);
		try {
			return await joinOnce(sessionId, useTicket);
		} finally {
			joinInFlight.delete(sessionId);
		}
	},

	async cancel(sessionId: number) {
		const res = await cancelAttendance(sessionId);
		if (res.ok) {
			await reloadAttendances();
			// 당일 취소 −1 · 시작 전 취소(당일 포함) 티켓 환원이 서버에서 일어난다.
			void waitPointActions.loadStatus();
			// 늦은 취소였다면 서버 트리거가 기록을 남겼다 — 홈 배너('다음 공개 때 19:00부터')를 바로 띄운다.
			void openDelayActions.load({ force: true });
		}
		return res;
	},

	/** 운영진: 참여목록에서 임의 참석자(회원/게스트) 제거. 성공 시 참석 목록 재조회. */
	async adminRemove(sessionId: number, memberId: string) {
		const res = await adminCancelAttendance(sessionId, memberId);
		if (res.ok) await reloadAttendances();
		return res;
	},

	/** 카풀 의향 — 화면 선반영 후 즉시 서버 전송. 실패 시 이전 값으로 롤백. */
	async setCarpool(sessionId: number, role: CarpoolRole) {
		const prev = findMine(sessionId)?.carpool_role ?? "none";
		if (prev === role) return { ok: true };
		patchMine(sessionId, { carpool_role: role }); // 낙관적
		const res = await setCarpoolRole(sessionId, role);
		if (!res.ok) patchMine(sessionId, { carpool_role: prev }); // 롤백
		return res;
	},

	/** 정모 식사(회식) 참여 — 화면 선반영 후 즉시 서버 전송. 실패 시 이전 값으로 롤백.
	 *  상태(status)를 바꾸지 않으므로 카풀과 같이 재조회하지 않는다(늦참 디바운스/직렬화도 불필요). */
	async setMeal(sessionId: number, joining: boolean) {
		const prev = findMine(sessionId)?.meal_joining ?? true;
		if (prev === joining) return { ok: true };
		patchMine(sessionId, { meal_joining: joining }); // 낙관적
		const res = await setMealJoining(sessionId, joining);
		if (!res.ok) patchMine(sessionId, { meal_joining: prev }); // 롤백
		return res;
	},

	/** 내가 데려온 게스트의 식사 참여 — 게스트는 계정이 없어 초대 회원이 대신 고른다(서버가 소유권 검사). */
	async setGuestMeal(
		sessionId: number,
		guestMemberId: string,
		joining: boolean,
	) {
		const prev = findRow(sessionId, guestMemberId)?.meal_joining ?? true;
		if (prev === joining) return { ok: true };
		patchRow(sessionId, guestMemberId, { meal_joining: joining }); // 낙관적
		const res = await setMealJoining(sessionId, joining, guestMemberId);
		if (!res.ok) patchRow(sessionId, guestMemberId, { meal_joining: prev }); // 롤백
		return res;
	},

	/** 늦참 오프셋(같은 존 내 이동, 상태 불변) — 화면은 즉시, 서버 전송은 마지막 조작 후 500ms 디바운스. */
	setLate(sessionId: number, minutes: number) {
		patchMine(sessionId, { late_minutes: minutes }); // 낙관적(매 조작 즉시)
		const pending = lateSendTimers.get(sessionId);
		if (pending) clearTimeout(pending);
		lateSendTimers.set(
			sessionId,
			setTimeout(() => {
				lateSendTimers.delete(sessionId);
				void enqueueLate(sessionId, () =>
					setLateMinutes(sessionId, minutes),
				).then((res) => {
					// 실패 시, 혹은 예상 밖 상태 전환(경계 오판정) 시 서버 권위값으로 재동기화.
					if (!res.ok) void reloadAttendances();
				});
			}, LATE_DEBOUNCE_MS),
		);
	},

	/** 8시 경계 전환(정원 외 늦참 진입/복귀) — 확인 다이얼로그 승인 후 호출.
	 *  디바운스 중이던 오프셋 전송을 취소하고, 직렬화 체인 뒤에 전환 RPC를 이어 붙여(순서 보장)
	 *  전송한 뒤, 상태 변화·자동 승급 반영 위해 재조회한다. */
	async applyLateTransition(sessionId: number, minutes: number) {
		const pending = lateSendTimers.get(sessionId);
		if (pending) {
			clearTimeout(pending);
			lateSendTimers.delete(sessionId);
		}
		// 확정 자리를 정원 외 늦참으로 옮기면 서버가 늦은 취소로 기록할 수 있다(시작 1시간 전부터) — 그때만 다시 받는다.
		const wasConfirmed = findMine(sessionId)?.status === "confirmed";
		patchMine(sessionId, { late_minutes: minutes }); // 오프셋 낙관적 선반영
		const res = await enqueueLate(sessionId, () =>
			setLateMinutes(sessionId, minutes),
		);
		// 성공/실패 무관 재조회 — 상태(late_pool ↔ confirmed/waitlisted)·정원·승급을 서버 권위로 맞춘다.
		await reloadAttendances();
		if (res.ok && wasConfirmed) void openDelayActions.load({ force: true });
		return res;
	},

	/** 운영자: 카풀 편성 저장(공지 빌더). 저장 성공 시 스토어의 세션 carpool_groups 갱신. */
	async saveCarpoolGroups(sessionId: number, groups: CarpoolGroups) {
		const ok = await setCarpoolGroups(sessionId, groups);
		if (ok) {
			useScheduleStore.setState((s) => ({
				schedules: s.schedules.map((x) =>
					x.id === sessionId ? { ...x, carpool_groups: groups } : x,
				),
			}));
		}
		return ok;
	},

	async addGuest(
		sessionId: number,
		guest: { name: string; gender: Gender; skills: PlayerSkills },
	) {
		const res = await addGuestAttendance(sessionId, guest);
		if (res.ok) await reloadAttendances();
		return res;
	},

	async cancelGuest(sessionId: number, guestMemberId: string) {
		const res = await cancelGuestAttendance(sessionId, guestMemberId);
		if (res.ok) await reloadAttendances();
		return res;
	},
};
