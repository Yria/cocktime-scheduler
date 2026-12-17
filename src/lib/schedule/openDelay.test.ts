import { describe, it, expect } from "vitest";
import {
	OPEN_DELAY_EFFECTIVE_FROM,
	activeDelay,
	cancelStrikeRisk,
	delayedUntilMsForError,
	fmtDelayHM,
	fmtKoClock,
	fmtMdDow,
	isDelayedSession,
	isOpDelayScope,
	justEndedDelay,
	nextRevealAtMs,
	parseOpenDelayStatus,
	pendingRevealAtMs,
	revealAtMs,
	revealDayLabel,
	strikeReason,
	upcomingDelay,
	type OpenDelayStatus,
} from "./openDelay";
import type { SessionRow } from "../supabase/types";

// 시각은 전부 KST 벽시계로 적는다(기기 시간대 무관 — 테스트 머신이 UTC 여도 같은 결과여야 한다).
// 2027-01-03 = 일요일(공개일), 2027-01-04 = 월요일(평일 18:00 회차).
const kst = (wall: string) => Date.parse(`${wall}+09:00`);
const iso = (wall: string) => new Date(kst(wall)).toISOString();
const MIN = 60_000;
const EFF = Date.parse(OPEN_DELAY_EFFECTIVE_FROM);

const PLACES = [
	{ id: 1, charges_court_fee: false }, // 평일 체육관(대관비 없음)
	{ id: 2, charges_court_fee: true }, // 주말 대관 장소
];

type SessionLike = Pick<
	SessionRow,
	"id" | "scheduled_at" | "place_id" | "status" | "recurring_schedule_id"
>;
const sess = (over: Partial<SessionLike> = {}): SessionLike => ({
	id: 10,
	scheduled_at: iso("2027-01-04T18:00:00"),
	place_id: 1,
	status: "open",
	recurring_schedule_id: 1,
	...over,
});

describe("revealAtMs / nextRevealAtMs — 일요일 18:00 KST 경계", () => {
	it("일요일 17:59:59.999 는 지난주 공개", () => {
		expect(revealAtMs(kst("2027-01-03T17:59:59.999"))).toBe(kst("2026-12-27T18:00:00"));
	});
	it("일요일 18:00 정각은 그 공개(이하)", () => {
		expect(revealAtMs(kst("2027-01-03T18:00:00"))).toBe(kst("2027-01-03T18:00:00"));
	});
	it("일요일 18:59 · 19:00 도 같은 공개", () => {
		expect(revealAtMs(kst("2027-01-03T18:59:59.999"))).toBe(kst("2027-01-03T18:00:00"));
		expect(revealAtMs(kst("2027-01-03T19:00:00"))).toBe(kst("2027-01-03T18:00:00"));
	});
	it("토요일 밤·월요일 새벽은 직전 일요일 공개", () => {
		expect(revealAtMs(kst("2027-01-09T23:59:00"))).toBe(kst("2027-01-03T18:00:00"));
		expect(revealAtMs(kst("2027-01-04T00:00:00"))).toBe(kst("2027-01-03T18:00:00"));
	});
	it("KST 월요일 08:00 = UTC 일요일 23:00 이어도 KST 로 판정", () => {
		expect(revealAtMs(Date.parse("2027-01-03T23:00:00Z"))).toBe(kst("2027-01-03T18:00:00"));
	});
	it("다음 공개는 엄격히 뒤", () => {
		expect(nextRevealAtMs(kst("2027-01-03T17:59:00"))).toBe(kst("2027-01-03T18:00:00"));
		expect(nextRevealAtMs(kst("2027-01-03T18:00:00"))).toBe(kst("2027-01-10T18:00:00"));
	});
});

describe("isOpDelayScope — 서버 session_op_free 미러", () => {
	it("장소 없음(place_id null)은 범위", () => {
		expect(isOpDelayScope({ place_id: null }, PLACES)).toBe(true);
	});
	it("대관비 없는 장소는 범위, 대관 장소는 밖", () => {
		expect(isOpDelayScope({ place_id: 1 }, PLACES)).toBe(true);
		expect(isOpDelayScope({ place_id: 2 }, PLACES)).toBe(false);
	});
	it("장소 행을 못 찾으면(비활성 장소·장소 조회 실패) 범위 아님 — 대관비 회차에 거짓 경고를 띄우지 않는다", () => {
		expect(isOpDelayScope({ place_id: 99 }, PLACES)).toBe(false);
		expect(isOpDelayScope({ place_id: 1 }, [])).toBe(false);
		expect(isOpDelayScope({ place_id: null }, [])).toBe(true);
	});
});

describe("cancelStrikeRisk", () => {
	const base = {
		status: "confirmed" as const,
		confirmedAt: iso("2027-01-03T20:00:00"),
		scheduledAt: iso("2027-01-04T18:00:00"),
		opFree: true,
	};
	const cutoff = kst("2027-01-04T17:00:00");

	it("확정이 아니면(대기·정원 외 늦참) none", () => {
		const nowMs = kst("2027-01-04T17:30:00");
		expect(cancelStrikeRisk({ ...base, status: "waitlisted", nowMs }).risk).toBe("none");
		expect(cancelStrikeRisk({ ...base, status: "late_pool", nowMs }).risk).toBe("none");
	});
	it("대관 장소 · 회차 시각 없음은 none", () => {
		const nowMs = kst("2027-01-04T17:30:00");
		expect(cancelStrikeRisk({ ...base, opFree: false, nowMs }).risk).toBe("none");
		expect(cancelStrikeRisk({ ...base, scheduledAt: null, nowMs }).risk).toBe("none");
	});
	it("시작 1시간 전 1ms 전은 soon(경계 시각·반영 공개 같이)", () => {
		const r = cancelStrikeRisk({ ...base, nowMs: cutoff - 1 });
		expect(r).toEqual({ risk: "soon", cutoffMs: cutoff, revealAtMs: kst("2027-01-10T18:00:00") });
	});
	it("정확히 시작 1시간 전부터 now", () => {
		const r = cancelStrikeRisk({ ...base, nowMs: cutoff });
		expect(r.risk).toBe("now");
		expect(r.revealAtMs).toBe(kst("2027-01-10T18:00:00"));
	});
	it("시작 뒤 취소도 now", () => {
		expect(cancelStrikeRisk({ ...base, nowMs: kst("2027-01-04T19:30:00") }).risk).toBe("now");
	});
	it("확정 유예: 정확히 60분 경과면 now, 1ms 모자라면 grace", () => {
		const nowMs = kst("2027-01-04T17:30:00");
		expect(
			cancelStrikeRisk({ ...base, confirmedAt: iso("2027-01-04T16:30:00"), nowMs }).risk,
		).toBe("now");
		expect(
			cancelStrikeRisk({ ...base, confirmedAt: iso("2027-01-04T16:30:00.001"), nowMs }).risk,
		).toBe("grace");
	});
	it("confirmed_at 이 없으면 서버가 기록하지 않으므로 none", () => {
		const r = cancelStrikeRisk({ ...base, confirmedAt: null, nowMs: kst("2027-01-04T17:30:00") });
		expect(r.risk).toBe("none");
	});
	it("시행일: 취소 시각 기준 — 시행일 직전 1ms 는 none, 정각부터 now", () => {
		const sched = new Date(EFF + 30 * MIN).toISOString(); // 늦은 취소 구간이 시행일을 걸친 회차
		const a = { ...base, scheduledAt: sched, confirmedAt: new Date(EFF - 24 * 60 * MIN).toISOString() };
		expect(cancelStrikeRisk({ ...a, nowMs: EFF - 1 }).risk).toBe("none");
		expect(cancelStrikeRisk({ ...a, nowMs: EFF }).risk).toBe("now");
	});
	it("시행일 전이라도 회차가 시행일 이후면 soon, 회차도 시행일 전이면 none", () => {
		const after = new Date(EFF + 30 * MIN).toISOString();
		expect(cancelStrikeRisk({ ...base, scheduledAt: after, nowMs: EFF - 45 * MIN }).risk).toBe("soon");
		const before = new Date(EFF - 1).toISOString();
		expect(cancelStrikeRisk({ ...base, scheduledAt: before, nowMs: EFF - 3 * 60 * MIN }).risk).toBe("none");
	});
});

describe("activeDelay / upcomingDelay — 지연 창 [공개, 공개+60분)", () => {
	const strikes = [
		{ kind: "late_cancel" as const, sessionId: 3, sessionAt: iso("2026-12-29T18:00:00"), eventAt: iso("2026-12-29T17:20:00") },
	];
	const withCurrent: OpenDelayStatus = {
		delayMinutes: 60,
		cancelLeadMinutes: 60,
		effectiveFrom: OPEN_DELAY_EFFECTIVE_FROM,
		current: {
			revealAt: iso("2027-01-03T18:00:00"),
			until: iso("2027-01-03T19:00:00"),
			sessionIds: [5],
			strikes,
		},
		next: null,
	};
	const withNext: OpenDelayStatus = {
		...withCurrent,
		current: null,
		next: { revealAt: iso("2027-01-03T18:00:00"), until: iso("2027-01-03T19:00:00"), strikes },
	};

	it("current: 18:00 정각~18:59:59.999 는 막힘, 19:00 정각에 풀림", () => {
		expect(activeDelay(withCurrent, kst("2027-01-03T18:00:00"))?.sessionIds).toEqual([5]);
		expect(activeDelay(withCurrent, kst("2027-01-03T18:59:59.999"))).not.toBeNull();
		expect(activeDelay(withCurrent, kst("2027-01-03T19:00:00"))).toBeNull();
		expect(activeDelay(withCurrent, kst("2027-01-03T17:59:59.999"))).toBeNull();
	});
	it("받아 둔 next 가 공개 시각을 넘기면 지금 막힘(회차 목록은 화면 계산 → null)", () => {
		expect(activeDelay(withNext, kst("2027-01-03T17:59:59.999"))).toBeNull();
		const a = activeDelay(withNext, kst("2027-01-03T18:00:00"));
		expect(a?.untilMs).toBe(kst("2027-01-03T19:00:00"));
		expect(a?.sessionIds).toBeNull();
		expect(activeDelay(withNext, kst("2027-01-03T19:00:00"))).toBeNull();
	});
	it("upcomingDelay 는 공개 전까지만", () => {
		expect(upcomingDelay(withNext, kst("2027-01-03T17:59:59.999"))).not.toBeNull();
		expect(upcomingDelay(withNext, kst("2027-01-03T18:00:00"))).toBeNull();
		expect(upcomingDelay(withCurrent, kst("2027-01-03T17:00:00"))).toBeNull();
	});
	it("상태 없음은 null", () => {
		expect(activeDelay(null, kst("2027-01-03T18:10:00"))).toBeNull();
		expect(upcomingDelay(undefined, kst("2027-01-03T17:00:00"))).toBeNull();
	});

	// 홈 시계는 30초 틱이라 18:00 을 최대 30초 늦게 넘는다 — 그 사이 [참석하기]가 열려 보이지 않게
	// 공개 시각에 시계를 한 번 더 돌린다.
	it("pendingRevealAtMs: 화면 시계가 아직 못 넘은 공개 시각(next·current 모두)", () => {
		const R = kst("2027-01-03T18:00:00");
		// 받아 둔 next, 시계가 17:59:50 에 멈춰 있다 → 18:00 에 돌려야 한다
		expect(pendingRevealAtMs(withNext, R - 10_000)).toBe(R);
		// 공개 직후 새로 받은 current 인데 시계는 아직 공개 전 → 같은 시각(=바로 돌린다)
		expect(pendingRevealAtMs(withCurrent, R - 10_000)).toBe(R);
		// 이미 넘었으면 없음
		expect(pendingRevealAtMs(withNext, R)).toBeNull();
		expect(pendingRevealAtMs(withCurrent, R + 1)).toBeNull();
		expect(pendingRevealAtMs(null, R - 10_000)).toBeNull();
		// 둘 다 있으면 더 이른 쪽
		const both: OpenDelayStatus = {
			...withCurrent,
			next: { revealAt: iso("2027-01-10T18:00:00"), until: iso("2027-01-10T19:00:00"), strikes },
		};
		expect(pendingRevealAtMs(both, R - 10_000)).toBe(R);
		expect(pendingRevealAtMs(both, R + 1)).toBe(kst("2027-01-10T18:00:00"));
		// 시계가 멈춰 있는 동안에도 그 시각을 넘기면 창으로 본다(회귀: 18:00:17 까지 열려 보이던 버튼)
		expect(activeDelay(withNext, R - 10_000)).toBeNull();
		expect(activeDelay(withNext, pendingRevealAtMs(withNext, R - 10_000)!)).not.toBeNull();
	});

	it("justEndedDelay: 해제 시각부터 10분 동안만 방금 풀린 창", () => {
		const U = kst("2027-01-03T19:00:00");
		expect(justEndedDelay(withCurrent, U - 1)).toBeNull();
		expect(justEndedDelay(withCurrent, U)?.until).toBe(withCurrent.current!.until);
		expect(justEndedDelay(withNext, U + 9 * MIN)).not.toBeNull();
		expect(justEndedDelay(withNext, U + 10 * MIN)).toBeNull();
		expect(justEndedDelay(null, U)).toBeNull();
	});
});

describe("isDelayedSession", () => {
	const derived = {
		revealAtMs: kst("2027-01-03T18:00:00"),
		untilMs: kst("2027-01-03T19:00:00"),
		sessionIds: null,
		strikes: [],
	};
	it("지연 없음이면 false", () => {
		expect(isDelayedSession(sess(), PLACES, null)).toBe(false);
	});
	it("서버 목록이 있으면 그것만 본다", () => {
		const d = { ...derived, sessionIds: [10] };
		expect(isDelayedSession(sess({ id: 10 }), PLACES, d)).toBe(true);
		expect(isDelayedSession(sess({ id: 11 }), PLACES, d)).toBe(false);
	});
	it("직접 계산: KST 날짜 (공개 일요일, +7일] 만", () => {
		expect(isDelayedSession(sess(), PLACES, derived)).toBe(true); // 월 1/4
		expect(isDelayedSession(sess({ scheduled_at: iso("2027-01-03T19:00:00") }), PLACES, derived)).toBe(false); // 공개 당일
		expect(isDelayedSession(sess({ scheduled_at: iso("2027-01-10T18:00:00") }), PLACES, derived)).toBe(true); // +7 일요일
		expect(isDelayedSession(sess({ scheduled_at: iso("2027-01-11T00:00:00") }), PLACES, derived)).toBe(false); // +8
	});
	it("직접 계산: 대관 장소·모르는 장소·취소 회차는 막지 않는다, 장소 없음은 막는다", () => {
		expect(isDelayedSession(sess({ place_id: 2 }), PLACES, derived)).toBe(false);
		expect(isDelayedSession(sess({ place_id: 99 }), PLACES, derived)).toBe(false);
		expect(isDelayedSession(sess({ status: "cancelled" }), PLACES, derived)).toBe(false);
		expect(isDelayedSession(sess({ place_id: null }), PLACES, derived)).toBe(true);
	});
	it("직접 계산: 수동 추가 일회성(recurring_schedule_id null)은 공개와 무관하니 막지 않는다", () => {
		expect(isDelayedSession(sess({ recurring_schedule_id: null }), PLACES, derived)).toBe(false);
		// 서버 목록이 있으면 그것만 본다(서버도 일회성은 빼고 준다).
		expect(
			isDelayedSession(sess({ recurring_schedule_id: null }), PLACES, { ...derived, sessionIds: [10] }),
		).toBe(true);
	});
});

describe("delayedUntilMsForError", () => {
	it("상태가 없어도 창 안이면 공개+60분", () => {
		expect(delayedUntilMsForError(null, kst("2027-01-03T18:30:00"))).toBe(kst("2027-01-03T19:00:00"));
	});
	it("창 밖(기기 시계가 틀린 경우)이면 null", () => {
		expect(delayedUntilMsForError(null, kst("2027-01-03T19:00:00"))).toBeNull();
	});
});

describe("parseOpenDelayStatus", () => {
	it("RPC jsonb → 화면 타입", () => {
		const s = parseOpenDelayStatus({
			delay_minutes: 60,
			cancel_lead_minutes: 60,
			effective_from: OPEN_DELAY_EFFECTIVE_FROM,
			current: {
				reveal_at: "2027-01-03T09:00:00+00:00",
				until: "2027-01-03T10:00:00+00:00",
				session_ids: [7, "8"],
				strikes: [{ kind: "no_show", session_id: 3, session_at: "2026-12-29T09:00:00+00:00", event_at: "2026-12-29T09:00:00+00:00" }],
			},
			next: null,
		});
		expect(s?.current?.sessionIds).toEqual([7, 8]);
		expect(s?.current?.strikes[0]).toEqual({
			kind: "no_show",
			sessionId: 3,
			sessionAt: "2026-12-29T09:00:00+00:00",
			eventAt: "2026-12-29T09:00:00+00:00",
		});
		expect(s?.next).toBeNull();
	});
	it("모양이 틀리면 null / 깨진 창은 null", () => {
		expect(parseOpenDelayStatus(null)).toBeNull();
		expect(parseOpenDelayStatus("x")).toBeNull();
		expect(parseOpenDelayStatus({ current: { reveal_at: "bad", until: 1 } })?.current).toBeNull();
	});
});

describe("문구 헬퍼(KST)", () => {
	it("시각", () => {
		expect(fmtDelayHM(kst("2027-01-03T19:00:00"))).toBe("19:00");
		expect(fmtKoClock(kst("2027-01-03T19:00:00"))).toBe("오후 7시");
		expect(fmtKoClock(kst("2027-01-04T17:30:00"))).toBe("오후 5:30");
		expect(fmtKoClock(kst("2027-01-04T00:00:00"))).toBe("오전 12시");
	});
	it("날짜·공개일 라벨", () => {
		expect(fmtMdDow(kst("2027-01-04T18:00:00"))).toBe("1/4(월)");
		expect(revealDayLabel(kst("2027-01-10T18:00:00"), kst("2027-01-04T17:30:00"))).toBe("일요일(1/10)");
		expect(revealDayLabel(kst("2027-01-03T18:00:00"), kst("2027-01-03T17:30:00"))).toBe("오늘(1/3)");
	});
	it("사유", () => {
		expect(
			strikeReason({ kind: "late_cancel", sessionId: 1, sessionAt: iso("2026-12-29T18:00:00"), eventAt: iso("2026-12-29T17:20:00") }),
		).toBe("12/29(화) 늦은 취소");
		expect(
			strikeReason({ kind: "no_show", sessionId: 1, sessionAt: null, eventAt: iso("2026-12-30T18:00:00") }),
		).toBe("12/30(수) 노쇼");
	});
});
