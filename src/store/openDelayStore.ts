import { create } from "zustand";
import { activeDelay, revealAtMs, type OpenDelayStatus } from "../lib/schedule/openDelay";
import { fetchOpenDelayStatus } from "../lib/supabase/openDelay";
import { isRevealQuietWindow } from "../lib/supabase/schedule";

// 늦은 취소·노쇼 지연 상태 스토어. waitPointStore 관례(uncurried create + 별도 actions 객체)를 따른다.
//
// 갱신 시점 — 일정 목록을 다시 받을 때(scheduleActions.load: 홈 진입·당겨서 새로고침·포그라운드 복귀·
// 알림 수신, 일요일 18:00 공개 알림 포함) **10분에 한 번까지** + 참여 취소·늦참 전환 성공 직후와
// join_delayed 거절 직후(force — 바로 받는다). 새 폴링·구독은 붙이지 않는다(무료 플랜 호출 폭주·Log Ingestion
// 초과 이력). 결과는 거의 늘 같은 JSON 이고 바뀌는 때는 정해져 있다: 내 취소(force 로 다시 받음)·회차 종료
// (노쇼)·운영진 면제·시각 경계(화면이 스스로 계산).
//
// 공개 순간: 미리 받아 둔 next 가 있으면 화면이 공개 시각에 스스로 잠근다(activeDelay — 홈이 그 시각에
// 시계를 한 번 더 돌린다). 공개 전후 10분(isRevealQuietWindow)에는 기록이 없다고 알고 있는 회원은 아예
// 묻지 않고, 기록이 있거나 아직 모르는 회원만 5~20초 흩뿌려 묻는다 — join_session 이 몰리는 첫 몇 초를 피한다.

interface OpenDelayState {
	/** null = 아직 안 불러왔거나 조회 실패(DB 미배포 포함). 화면은 이때 아무 안내도 하지 않는다. */
	status: OpenDelayStatus | null;
}

export const useOpenDelayStore = create<OpenDelayState>(() => ({
	status: null,
}));

const set = useOpenDelayStore.setState;

/** 공개 직전·직후 창에서 요청을 흩뿌리는 지연(ms) — join_session 이 몰리는 T0+0~6초를 넘겨서. */
const RUSH_JITTER_MIN_MS = 5_000;
const RUSH_JITTER_SPAN_MS = 15_000;
/** 일반 갱신 최소 간격. 일정 sync 스로틀(10분)과 같은 근거 — 홈 재진입마다 같은 JSON 을 다시 받지 않는다. */
const MIN_INTERVAL_MS = 10 * 60_000;
/**
 * 지금 신청이 잠겨 있는(공개 직후 1시간) 회원의 갱신 최소 간격. 운영진이 오판정을 면제(open_delay_waive)하면
 * 당겨서 새로고침으로 곧 풀려야 한다 — 10분을 기다리면 그 사이 자리가 다 찬다. 잠긴 회원은 소수라 부하가 작다.
 */
const LOCKED_MIN_INTERVAL_MS = 30_000;

let running = false;
/**
 * 도는 중에 또 불렸다 — 끝나면 한 번 더 받는다(취소 직후 요청이 그 전 응답에 묻히지 않게).
 * 이미 받아 둔 상태가 있는데 force 가 아닌 요청이면 세우지 않는다 — 지금 나가는 조회가 같은 일을 한다.
 * 상태가 없으면(첫 조회 중 · 회원 전환 reset 직후) 세운다 — 버려진 응답 뒤에 새 회원 것을 받아야 한다.
 */
let again = false;
/** 그 '한 번 더'가 force 요청이었다(간격 제한·흩뿌림 없이 바로). */
let againForced = false;
/** 공개 창 흩뿌림으로 자는 중이면 깨우는 함수 — force 요청은 기다리지 않는다. */
let wake: (() => void) | null = null;
/**
 * 마지막으로 상태를 성공적으로 받은 조회의 **시작** 시각(ms). 메모리에만 둔다 — 새로 켠 앱은 status 가
 * null 이라 늘 받는다(localStorage 에 두면 막 켠 앱이 안내 없이 10분을 보낼 수 있다).
 */
let lastFetchedAt = 0;
/** reset 세대. 로그아웃 뒤 늦게 도착한 응답이 남의 상태를 되살리지 않게 한다. */
let generation = 0;

/**
 * 최근에 받은 값으로 충분한가. 10분 안이라도 그 사이 공개(일요일 18:00)를 넘었으면 아니다 — 그 전에 받은
 * next 가 낡았을 수 있다(면제·회차 취소). 그 경우의 재조회도 공개 창 안에서는 아래 규칙으로 걸러진다.
 */
function isFresh(nowMs: number): boolean {
	const status = useOpenDelayStore.getState().status;
	if (status === null || revealAtMs(lastFetchedAt) !== revealAtMs(nowMs)) return false;
	const minInterval =
		activeDelay(status, nowMs) !== null ? LOCKED_MIN_INTERVAL_MS : MIN_INTERVAL_MS;
	return nowMs - lastFetchedAt < minInterval;
}

export const openDelayActions = {
	/**
	 * 상태를 새로 받는다. 겹쳐 불리면 하나로 합치되 마지막 요청 뒤의 상태로 끝나게 한 번 더 받는다.
	 * 실패하면 이전 값을 지우지 않는다 — 공개 순간 일시 과부하로 한 번 실패했다고 버튼 안내가 사라지면
	 * 눌렀다가 거절당하는 사람만 늘어난다(어차피 창이 끝나면 화면이 스스로 풀린다).
	 * @param opts.force 간격 제한·공개 창 흩뿌림 없이 바로 받는다(내 취소·늦참 전환 직후, join_delayed 직후).
	 */
	async load(opts: { force?: boolean } = {}) {
		const force = opts.force === true;
		if (running) {
			if (force) {
				again = true;
				againForced = true;
				wake?.();
			} else if (useOpenDelayStore.getState().status === null) {
				again = true;
			}
			return;
		}
		if (!force && isFresh(Date.now())) return;
		running = true;
		let forced = force;
		try {
			do {
				const gen = generation;
				if (!forced && isRevealQuietWindow(new Date())) {
					// 기록이 없다고 알고 있으면 공개 순간에 다시 물어도 답이 같다(그 사이 기록이 생기는 경로는
					// 진행된 회차의 종료뿐인데, 그건 공개 순간에 일어나지 않는다). 모르는 기록은 서버 가드가
					// 막고, 그 거절(join_delayed)이 force 로 다시 받아 다른 카드도 잠근다.
					const cached = useOpenDelayStore.getState().status;
					if (cached && !cached.current && !cached.next) break;
					await new Promise<void>((resolve) => {
						const t = setTimeout(
							resolve,
							RUSH_JITTER_MIN_MS + Math.random() * RUSH_JITTER_SPAN_MS,
						);
						wake = () => {
							clearTimeout(t);
							resolve();
						};
					});
					wake = null;
				}
				// 흩뿌림 **뒤**에 내린다 — 기다리는 동안 들어온 force 요청은 곧 나갈 이 조회가 이미 덮는다.
				// 조회 중에 들어온 force 요청(취소 직후 등)만 한 번 더 받게 한다.
				again = false;
				againForced = false;
				const startedAt = Date.now();
				const status = await fetchOpenDelayStatus();
				if (gen === generation && status) {
					set({ status });
					lastFetchedAt = startedAt;
				}
				forced = againForced;
			} while (again);
		} finally {
			running = false;
			wake = null;
		}
	},

	/** 로그아웃·회원 전환 시 초기화(다른 사람의 제재 안내가 남아 보이지 않게). */
	reset() {
		generation += 1;
		again = false;
		againForced = false;
		lastFetchedAt = 0;
		set({ status: null });
	},
};
