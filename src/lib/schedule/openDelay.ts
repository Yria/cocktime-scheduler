import type { AttendanceStatus, PlaceRow, SessionRow } from "../supabase/types";
import { WEEKDAY_LABELS } from "./recurrence";
import { fmtHM } from "./timeFmt";

// 늦은 취소·노쇼 → 일요일 공개 신청 1시간 지연(open delay)의 클라 미러.
//
// 규칙의 진실은 서버다(마이그레이션 20261217000000_open_delay_strikes.sql — 스트라이크 기록 트리거,
// join_session 의 'join_delayed' 가드, 상태 RPC open_delay_my_status. 잠그는 회차 범위는
// 20261218000000_open_delay_all_sessions.sql 에서 정정: 기록은 대관비 없는 회차에서만 생기고,
// 지연은 그 주에 열린 모든 정기 회차에 걸린다). 여기 있는 것은 화면이
// 미리 알려 주기 위한 미러뿐이라, 상수·경계가 서버와 어긋나면 다이얼로그와 버튼이 거짓말을 한다.
// 서버 쪽을 바꾸면 이 파일의 상수·경계 테스트(openDelay.test.ts)도 같이 고친다.
//
// 모든 함수는 시각을 인자(nowMs)로 받는 순수 함수다 — 경계(시작 1시간 전, 확정 1시간, 일요일 18:00)를
// 테스트에서 밀리초 단위로 고정해 확인하기 위해서다.

/** 공개(일요일 18:00) 뒤 신청이 막히는 분. 서버 open_delay_minutes() 미러. */
export const OPEN_DELAY_MINUTES = 60;
/** 회차 시작 몇 분 전부터의 취소가 '늦은 취소'인가. 서버 open_delay_cancel_lead() 미러. */
export const OPEN_DELAY_CANCEL_LEAD_MIN = 60;
/**
 * 확정 유예(분) — 확정된 지 이 시간이 안 된 취소는 기록하지 않는다. 대기에서 막 승급된 사람이
 * 바로 빼는 건 오조작·불가피로 본다(회계 dues_is_day_cancel_chargeable 과 같은 1시간).
 */
export const OPEN_DELAY_CONFIRM_GRACE_MIN = 60;
/** 시행일 — 이 시각부터 기록한다. 서버 open_delay_effective_from() 미러. */
export const OPEN_DELAY_EFFECTIVE_FROM = "2026-12-21T00:00:00+09:00";
/** 규칙 안내 공지 경로(다이얼로그 '자세히 보기'·내 제재 배너가 연다). */
export const OPEN_DELAY_NOTICE_PATH = "/notices/open-delay";

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
/** 한국은 DST 가 없어 +9h 고정 산술로 충분하다(기기 시간대와 무관). */
const KST_OFFSET_MS = 9 * HOUR_MS;
/** 주간 일정 공개 시각(KST 시). 서버 reveal cron 과 같다. */
const REVEAL_HOUR_KST = 18;
const EFFECTIVE_FROM_MS = Date.parse(OPEN_DELAY_EFFECTIVE_FROM);

/** 에포크 ms → KST 달력 날짜의 일련번호(1970-01-01 KST = 0). 날짜 비교·차이 계산용. */
function kstDayIndex(ms: number): number {
	return Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
}

/**
 * 지금 시각 — **이벤트 핸들러 전용**(다이얼로그를 연 순간 등). 렌더 중에 부르지 않는다. 사용자 컴포넌트의
 * onChange 처럼 컴파일러가 '렌더 밖'임을 증명하지 못하는 핸들러에서 쓴다(board/draftMutations.nowMs 와 같은 관례).
 */
export function eventClockMs(): number {
	return Date.now();
}

function toIso(ms: number): string {
	return new Date(ms).toISOString();
}

// ── 공개 시각 ──────────────────────────────────────────────────

/**
 * nowMs 이하의 가장 최근 일요일 18:00 KST(공개 시각 R). 서버 open_delay_reveal_at(p_now) 미러.
 * 기준은 reveal_horizon_kst_date() 와 같다 — 이번 주 일요일 18:00 이 지금 이후면 7일 전 일요일.
 * 정확히 18:00 이면 그 공개가 R 이다(이하).
 */
export function revealAtMs(nowMs: number): number {
	const day = kstDayIndex(nowMs);
	// 1970-01-01 은 목요일(dow 4) — 일련번호에서 요일을 바로 얻는다.
	const dow = (((day + 4) % 7) + 7) % 7;
	let r = (day - dow) * DAY_MS + REVEAL_HOUR_KST * HOUR_MS - KST_OFFSET_MS;
	if (r > nowMs) r -= 7 * DAY_MS;
	return r;
}

/** 다음 공개 시각(R + 7일) — nowMs 보다 엄격히 뒤. */
export function nextRevealAtMs(nowMs: number): number {
	return revealAtMs(nowMs) + 7 * DAY_MS;
}

// ── 기록 범위 ──────────────────────────────────────────────────

/**
 * 이 회차에서 늦은 취소·노쇼가 **기록되는가**(대관비 없는 장소) — 서버 session_op_free 미러(취소·늦참 다이얼로그 안내용).
 * 신청을 **잠그는** 범위가 아니다 — 그건 장소와 무관한 isDelayedSession(20261218000000).
 * 장소가 없으면(place_id null) 서버와 같이 범위다.
 *
 * 장소 id 가 있는데 목록에서 못 찾으면 **범위 아님**으로 본다(서버의 coalesce(…, false) 와 일부러 다르다).
 * 클라 장소 목록은 활성 장소만 받고(fetchPlaces), 장소 조회만 실패하면 빈 목록이 될 수도 있다 — 그때
 * '범위'로 치면 대관비 회차에서 거짓 경고가 뜬다. 모르면 안내를 빼는 쪽이 낫다(규칙은 서버가 적용한다).
 */
export function isOpDelayScope(
	session: Pick<SessionRow, "place_id">,
	places: ReadonlyArray<Pick<PlaceRow, "id" | "charges_court_fee">>,
): boolean {
	if (session.place_id == null) return true;
	const place = places.find((p) => p.id === session.place_id);
	return place != null && !place.charges_court_fee;
}

// ── 취소 다이얼로그: 지금 취소하면 기록되나 ─────────────────────────

/**
 * 지금 참여 취소(또는 확정 자리를 정원 외 늦참으로 전환)를 누르면 어떻게 되나.
 *  - now   : 기록된다(시작 1시간 전 이후 + 확정 1시간 경과 + 시행일 이후).
 *  - grace : 시간은 지났지만 확정된 지 1시간이 안 돼 면제.
 *  - soon  : 아직 시작 1시간 전 이전 — 언제부터 기록되는지 미리 알린다(노쇼 포함).
 *  - none  : 해당 없음(범위 밖 · 확정 아님 · 시각 없음 · 시행일 전 · 확정 시각 모름).
 */
export type CancelStrikeRisk = "now" | "soon" | "grace" | "none";

export interface CancelStrikeInfo {
	risk: CancelStrikeRisk;
	/** 늦은 취소가 시작되는 시각(= 시작 − 60분). 회차 시각이 없으면 null. "17:00부터" 문구용. */
	cutoffMs: number | null;
	/** 이 취소(또는 노쇼)가 반영될 공개 시각. now/soon 일 때만. "일요일(1/10)" 문구용. */
	revealAtMs: number | null;
}

export function cancelStrikeRisk({
	status,
	confirmedAt,
	scheduledAt,
	opFree,
	nowMs,
}: {
	status: AttendanceStatus | null | undefined;
	confirmedAt: string | null | undefined;
	scheduledAt: string | null | undefined;
	opFree: boolean;
	nowMs: number;
}): CancelStrikeInfo {
	const none = (cutoffMs: number | null = null): CancelStrikeInfo => ({
		risk: "none",
		cutoffMs,
		revealAtMs: null,
	});
	// 대기·(이미 옮겨 둔) 정원 외 늦참은 정원 자리를 쥐고 있지 않았다 — 빼도 남의 자리를 막지 않는다.
	// 확정 자리를 정원 외 늦참으로 옮기는 것도 서버는 늦은 취소로 기록하므로(같은 컷오프·유예) 그 다이얼로그는
	// 옮기기 전 상태(confirmed)로 이 함수를 부른다.
	if (status !== "confirmed" || !opFree || !scheduledAt) return none();
	const schedMs = Date.parse(scheduledAt);
	if (!Number.isFinite(schedMs)) return none();
	const cutoffMs = schedMs - OPEN_DELAY_CANCEL_LEAD_MIN * MIN_MS;

	if (nowMs < cutoffMs) {
		// 아직 늦은 취소 구간 전. 시행일 전이라도 회차가 시행일 이후면 노쇼·늦은 취소가 기록될 수 있으니
		// 미리 알린다(노쇼 기록 기준이 회차 시각 >= 시행일 이다).
		if (schedMs < EFFECTIVE_FROM_MS) return none(cutoffMs);
		return { risk: "soon", cutoffMs, revealAtMs: nextRevealAtMs(cutoffMs) };
	}
	// 늦은 취소 구간(시작 뒤 포함). 시행일은 **취소 시각** 기준이다.
	if (nowMs < EFFECTIVE_FROM_MS) return none(cutoffMs);
	// 서버 술어가 confirmed_at is not null 을 요구한다 — 모르면 기록되지 않는다.
	const confMs = confirmedAt ? Date.parse(confirmedAt) : Number.NaN;
	if (!Number.isFinite(confMs)) return none(cutoffMs);
	if (nowMs - confMs < OPEN_DELAY_CONFIRM_GRACE_MIN * MIN_MS)
		return { risk: "grace", cutoffMs, revealAtMs: null };
	return { risk: "now", cutoffMs, revealAtMs: nextRevealAtMs(nowMs) };
}

// ── 상태 RPC(open_delay_my_status) ────────────────────────────────

export type OpenDelayStrikeKind = "late_cancel" | "no_show";

export interface OpenDelayStrike {
	kind: OpenDelayStrikeKind;
	sessionId: number;
	/** 회차 시각(사유 문구의 날짜). 회차 시각이 없던 행은 null. */
	sessionAt: string | null;
	/** 늦은 취소 = 취소한 시각, 노쇼 = 회차 시작 시각. 어느 공개에 반영되나의 기준. */
	eventAt: string;
}

export interface OpenDelayWindow {
	/** 공개 시각(일요일 18:00 KST) ISO */
	revealAt: string;
	/** 신청이 열리는 시각(공개 + 60분) ISO */
	until: string;
	strikes: OpenDelayStrike[];
}

export interface OpenDelayCurrent extends OpenDelayWindow {
	/** 지금 신청이 막힌 회차 id(서버 계산: 정기 회차 · 이번 공개로 열린 주 · 취소 아님 — 장소 무관). */
	sessionIds: number[];
}

export interface OpenDelayStatus {
	delayMinutes: number;
	cancelLeadMinutes: number;
	effectiveFrom: string;
	/** 지금이 [R, R+60분) 이고 R 에 반영되는 스트라이크가 있을 때. */
	current: OpenDelayCurrent | null;
	/** 다음 공개(R+7일)에 반영될 스트라이크가 이미 있을 때. */
	next: OpenDelayWindow | null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
	return v != null && typeof v === "object" && !Array.isArray(v)
		? (v as Record<string, unknown>)
		: null;
}

function parseStrikes(v: unknown): OpenDelayStrike[] {
	if (!Array.isArray(v)) return [];
	const out: OpenDelayStrike[] = [];
	for (const item of v) {
		const r = asRecord(item);
		if (!r) continue;
		const kind = r.kind === "no_show" ? "no_show" : r.kind === "late_cancel" ? "late_cancel" : null;
		if (!kind || typeof r.event_at !== "string") continue;
		out.push({
			kind,
			sessionId: Number(r.session_id),
			sessionAt: typeof r.session_at === "string" ? r.session_at : null,
			eventAt: r.event_at,
		});
	}
	return out;
}

function parseWindow(v: unknown): OpenDelayWindow | null {
	const r = asRecord(v);
	if (!r || typeof r.reveal_at !== "string" || typeof r.until !== "string")
		return null;
	if (!Number.isFinite(Date.parse(r.reveal_at)) || !Number.isFinite(Date.parse(r.until)))
		return null;
	return { revealAt: r.reveal_at, until: r.until, strikes: parseStrikes(r.strikes) };
}

/**
 * open_delay_my_status 의 jsonb → 화면 타입. 모양이 틀리면 null(화면은 아무 안내도 하지 않는다 —
 * 서버가 진실이라 안내가 빠져도 신청은 서버 가드가 막는다).
 */
export function parseOpenDelayStatus(raw: unknown): OpenDelayStatus | null {
	const d = asRecord(raw);
	if (!d) return null;
	const win = parseWindow(d.current);
	const cur = asRecord(d.current);
	const current: OpenDelayCurrent | null =
		win && cur
			? {
					...win,
					sessionIds: Array.isArray(cur.session_ids)
						? cur.session_ids.map(Number).filter(Number.isFinite)
						: [],
				}
			: null;
	return {
		delayMinutes: Number(d.delay_minutes ?? OPEN_DELAY_MINUTES),
		cancelLeadMinutes: Number(d.cancel_lead_minutes ?? OPEN_DELAY_CANCEL_LEAD_MIN),
		effectiveFrom:
			typeof d.effective_from === "string" ? d.effective_from : OPEN_DELAY_EFFECTIVE_FROM,
		current,
		next: parseWindow(d.next),
	};
}

// ── 운영진 회차 목록(open_delay_session_strikes) ──────────────────────

/**
 * 회차 시트의 기록 한 줄 상태 — 서버가 정한다(open_delay_strike_counts 를 클라에 옮겨 적지 않는다).
 * pending = 반영 예정([면제] 대상) · applied = 이미 반영됨 · joined = 와서 합류해 자동 제외 ·
 * void = 회차 취소/미진행 종료로 자동 제외 · waived = 운영진 면제.
 */
export type SessionStrikeState = "pending" | "applied" | "joined" | "void" | "waived";

export interface SessionStrike {
	id: number;
	memberId: string;
	name: string;
	kind: OpenDelayStrikeKind;
	/** 늦은 취소 = 취소한 시각, 노쇼 = 회차 시작 시각(KST ISO) */
	eventAt: string;
	/** 반영되는(되었던) 공개 시각 — 일요일 18:00 */
	revealAt: string;
	/** 신청이 열리는 시각(공개 + 60분) */
	until: string;
	state: SessionStrikeState;
	waivedAt: string | null;
	/** 면제한 운영진 이름 */
	waivedBy: string | null;
	waiveNote: string | null;
}

const SESSION_STRIKE_STATES: readonly SessionStrikeState[] = [
	"pending",
	"applied",
	"joined",
	"void",
	"waived",
];

const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);

/** open_delay_session_strikes 의 jsonb 배열 → 화면 타입. 배열이 아니면 null, 모양이 틀린 행은 건너뛴다. */
export function parseSessionStrikes(raw: unknown): SessionStrike[] | null {
	if (!Array.isArray(raw)) return null;
	const out: SessionStrike[] = [];
	for (const item of raw) {
		const r = asRecord(item);
		if (!r) continue;
		const kind = r.kind === "no_show" ? "no_show" : r.kind === "late_cancel" ? "late_cancel" : null;
		const state = SESSION_STRIKE_STATES.find((s) => s === r.state);
		const id = Number(r.id);
		if (
			!kind ||
			!state ||
			!Number.isFinite(id) ||
			typeof r.event_at !== "string" ||
			typeof r.reveal_at !== "string" ||
			typeof r.until !== "string"
		)
			continue;
		out.push({
			id,
			memberId: String(r.member_id ?? ""),
			name: typeof r.name === "string" ? r.name : "",
			kind,
			eventAt: r.event_at,
			revealAt: r.reveal_at,
			until: r.until,
			state,
			waivedAt: strOrNull(r.waived_at),
			waivedBy: strOrNull(r.waived_by),
			waiveNote: strOrNull(r.waive_note),
		});
	}
	return out;
}

// ── 지금 막혀 있나 / 다음 공개에 막히나 ────────────────────────────

export interface ActiveDelay {
	revealAtMs: number;
	untilMs: number;
	/**
	 * 막힌 회차 id. 서버가 준 current 면 그 목록, 받아 둔 next 가 공개 시각을 넘겨 '지금'이 된 경우면
	 * null(서버에 다시 묻기 전까지 화면이 같은 기준으로 계산한다 — isDelayedSession).
	 */
	sessionIds: number[] | null;
	strikes: OpenDelayStrike[];
}

/**
 * 지금 [공개, 공개+60분) 지연 창 안인가. 서버가 준 current 를 먼저 보고, 없으면 미리 받아 둔 next 가
 * 공개 시각을 넘겼는지 본다 — 일요일 18:00 에 상태를 다시 받지 못해도(공개 순간 몰림·조회 실패)
 * 화면이 같은 결과를 낸다. 창이 끝나면(until 도달) null.
 * nowMs 는 화면 시계다 — 홈은 공개 시각에 맞춰 시계를 한 번 더 돌린다(pendingRevealAtMs).
 */
export function activeDelay(
	status: OpenDelayStatus | null | undefined,
	nowMs: number,
): ActiveDelay | null {
	if (!status) return null;
	const cur = status.current;
	if (cur) {
		const r = Date.parse(cur.revealAt);
		const u = Date.parse(cur.until);
		if (r <= nowMs && nowMs < u)
			return { revealAtMs: r, untilMs: u, sessionIds: cur.sessionIds, strikes: cur.strikes };
	}
	const nx = status.next;
	if (nx) {
		const r = Date.parse(nx.revealAt);
		const u = Date.parse(nx.until);
		if (r <= nowMs && nowMs < u)
			return { revealAtMs: r, untilMs: u, sessionIds: null, strikes: nx.strikes };
	}
	return null;
}

/** 다음 공개에 반영될 기록이 있고 그 공개가 아직 오지 않았으면 그 창. 미리 알리는 배너용. */
export function upcomingDelay(
	status: OpenDelayStatus | null | undefined,
	nowMs: number,
): OpenDelayWindow | null {
	const nx = status?.next;
	if (!nx) return null;
	return nowMs < Date.parse(nx.revealAt) ? nx : null;
}

/**
 * 화면 시계(nowMs)가 아직 넘지 않은 가장 이른 공개 시각 — current·next 어느 쪽이든. 없으면 null.
 * 홈은 30초마다만 시계를 돌리므로, 이 시각에 한 번 더 돌려야 18:00 정각부터 버튼이 잠긴다(activeDelay 는
 * 공개 <= now 일 때만 창으로 본다). 공개 직후 받은 current 가 멈춘 시계보다 앞서 있어도 이 값이 잡는다.
 */
export function pendingRevealAtMs(
	status: OpenDelayStatus | null | undefined,
	nowMs: number,
): number | null {
	let best: number | null = null;
	for (const w of [status?.current, status?.next]) {
		if (!w) continue;
		const r = Date.parse(w.revealAt);
		if (Number.isFinite(r) && r > nowMs && (best == null || r < best)) best = r;
	}
	return best;
}

/**
 * 해제(19:00) 직후 잠깐, 방금 풀린 창 — 배너가 사라지며 목록이 위로 밀려 연타하던 손가락이 다른 걸
 * 누르지 않도록 자리를 지키는 데 쓴다. 해제 시각부터 graceMs 동안만 돌려준다.
 */
export function justEndedDelay(
	status: OpenDelayStatus | null | undefined,
	nowMs: number,
	graceMs = 10 * MIN_MS,
): OpenDelayWindow | null {
	for (const w of [status?.current, status?.next]) {
		if (!w) continue;
		const u = Date.parse(w.until);
		if (Number.isFinite(u) && u <= nowMs && nowMs < u + graceMs) return w;
	}
	return null;
}

/**
 * 이 회차의 [참석하기]를 막아야 하나. 서버 가드의 범위 미러(20261218000000):
 * 정기 회차 · KST 날짜가 (공개 일요일, +7일] · 취소 아님. **장소(대관비)는 보지 않는다** — 기록은
 * 대관비 없는 회차에서만 생기지만(isOpDelayScope), 페널티는 그 주에 열린 모든 정기 회차에 걸린다.
 * 서버가 준 목록이 있으면 그것만 믿는다.
 * 수동 추가 일회성(recurring_schedule_id null)은 만든 즉시 열려 신청을 받던 회차라 공개와 무관하다.
 */
export function isDelayedSession(
	session: Pick<SessionRow, "id" | "scheduled_at" | "status" | "recurring_schedule_id">,
	delay: ActiveDelay | null,
): boolean {
	if (!delay) return false;
	if (delay.sessionIds) return delay.sessionIds.includes(session.id);
	if (!session.scheduled_at || session.status === "cancelled") return false;
	if (session.recurring_schedule_id == null) return false;
	const sunday = kstDayIndex(delay.revealAtMs);
	const day = kstDayIndex(Date.parse(session.scheduled_at));
	return day > sunday && day <= sunday + 7;
}

/**
 * join_delayed 거절을 받았을 때 안내할 신청 시작 시각. 지연 창 안에서만 거절되므로 상태가 없어도
 * '가장 최근 공개 + 60분'으로 구할 수 있다. 기기 시계가 틀려 그 시각이 이미 지났으면 null.
 */
export function delayedUntilMsForError(
	status: OpenDelayStatus | null | undefined,
	nowMs: number,
): number | null {
	const active = activeDelay(status, nowMs);
	if (active) return active.untilMs;
	const until = revealAtMs(nowMs) + OPEN_DELAY_MINUTES * MIN_MS;
	return nowMs < until ? until : null;
}

// ── 문구 헬퍼(KST 고정) ─────────────────────────────────────────

/** "19:00" (24시간제) */
export function fmtDelayHM(ms: number): string {
	return fmtHM(toIso(ms));
}

/** "오후 7시" / "오후 7:30" — 문장 속 시각. */
export function fmtKoClock(ms: number): string {
	const kst = new Date(ms + KST_OFFSET_MS);
	const h = kst.getUTCHours();
	const m = kst.getUTCMinutes();
	const h12 = h % 12 === 0 ? 12 : h % 12;
	const ampm = h < 12 ? "오전" : "오후";
	return m === 0 ? `${ampm} ${h12}시` : `${ampm} ${h12}:${String(m).padStart(2, "0")}`;
}

/** "12/23(화)" */
export function fmtMdDow(ms: number): string {
	const kst = new Date(ms + KST_OFFSET_MS);
	return `${kst.getUTCMonth() + 1}/${kst.getUTCDate()}(${WEEKDAY_LABELS[kst.getUTCDay()]})`;
}

/**
 * 공개 날을 지금 기준으로 부른다: 같은 날이면 "오늘(1/3)", 아니면 "일요일(1/10)".
 * '다음 일요일'·'이번 일요일'은 토요일에 보면 어느 주인지 갈려 날짜를 붙여도 헷갈린다 — 요일+날짜로만 쓴다.
 */
export function revealDayLabel(revealMs: number, nowMs: number): string {
	const kst = new Date(revealMs + KST_OFFSET_MS);
	const md = `${kst.getUTCMonth() + 1}/${kst.getUTCDate()}`;
	return kstDayIndex(revealMs) === kstDayIndex(nowMs) ? `오늘(${md})` : `일요일(${md})`;
}

/** 사유 한 줄: "12/23(화) 늦은 취소" / "12/23(화) 노쇼". 회차 시각이 없으면 기록 시각 날짜. */
export function strikeReason(strike: OpenDelayStrike): string {
	const at = Date.parse(strike.sessionAt ?? strike.eventAt);
	const day = Number.isFinite(at) ? `${fmtMdDow(at)} ` : "";
	return `${day}${strike.kind === "no_show" ? "노쇼" : "늦은 취소"}`;
}
