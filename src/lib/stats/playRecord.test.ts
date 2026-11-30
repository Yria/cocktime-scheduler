import { describe, expect, it } from "vitest";
import {
	buildGrass,
	dateRange,
	dayNum,
	daysAgoLabel,
	fullDate,
	GRASS_MIN_WEEKS,
	grassLevel,
	kstToday,
	mondayOf,
	monthName,
	type PlayDay,
	shortDate,
	summarizeHighlights,
	summarizePlayRecord,
	weekdayOf,
	ymdOf,
} from "./playRecord";

const days = (...pairs: [string, number][]): PlayDay[] =>
	pairs.map(([d, g]) => ({ d, g }));

describe("날짜 도우미", () => {
	it("일 번호 왕복", () => {
		expect(ymdOf(dayNum("2026-11-30"))).toBe("2026-11-30");
		expect(Number.isNaN(dayNum("2026/11/30"))).toBe(true);
	});
	it("mondayOf — 월요일 시작 주", () => {
		expect(ymdOf(mondayOf(dayNum("2026-11-30")))).toBe("2026-11-30"); // 월
		expect(ymdOf(mondayOf(dayNum("2026-11-29")))).toBe("2026-11-23"); // 일
		expect(ymdOf(mondayOf(dayNum("2027-01-01")))).toBe("2026-12-28"); // 금, 해 넘김
	});
});

describe("summarizePlayRecord", () => {
	it("빈 입력", () => {
		expect(summarizePlayRecord([], "2026-11-30")).toEqual({
			totalDays: 0,
			totalGames: 0,
			avgGamesPerDay: 0,
			thisMonthDays: 0,
			thisMonthGames: 0,
			currentDayStreak: 0,
			bestDayStreak: 0,
			currentWeekStreak: 0,
			bestWeekStreak: 0,
			firstDay: null,
			lastDay: null,
		});
	});

	it("합계·평균·이번 달", () => {
		const s = summarizePlayRecord(
			days(["2026-10-31", 4], ["2026-11-01", 3], ["2026-11-20", 6]),
			"2026-11-30",
		);
		expect(s.totalDays).toBe(3);
		expect(s.totalGames).toBe(13);
		expect(s.avgGamesPerDay).toBe(4.3);
		expect(s.thisMonthDays).toBe(2);
		expect(s.thisMonthGames).toBe(9);
		expect(s.firstDay).toBe("2026-10-31");
		expect(s.lastDay).toBe("2026-11-20");
	});

	it("연속 일수 — 달·해 경계를 넘어 이어진다", () => {
		const s = summarizePlayRecord(
			days(
				["2026-12-30", 1],
				["2026-12-31", 2],
				["2027-01-01", 3],
				["2027-01-02", 1],
			),
			"2027-01-02",
		);
		expect(s.currentDayStreak).toBe(4);
		expect(s.bestDayStreak).toBe(4);
		const m = summarizePlayRecord(
			days(["2026-10-31", 1], ["2026-11-01", 1]),
			"2026-11-01",
		);
		expect(m.currentDayStreak).toBe(2);
	});

	it("오늘 기록이 아직 없으면 어제까지를 현재 연속으로 본다", () => {
		const s = summarizePlayRecord(
			days(["2026-11-28", 2], ["2026-11-29", 5]),
			"2026-11-30",
		);
		expect(s.currentDayStreak).toBe(2);
	});

	it("어제도 없으면 현재 연속은 0, 최장은 남는다", () => {
		const s = summarizePlayRecord(
			days(
				["2026-11-01", 2],
				["2026-11-02", 2],
				["2026-11-03", 2],
				["2026-11-27", 1],
				["2026-11-28", 1],
			),
			"2026-11-30",
		);
		expect(s.currentDayStreak).toBe(0);
		expect(s.bestDayStreak).toBe(3);
	});

	it("중간이 끊기면 거기서 멈춘다", () => {
		const s = summarizePlayRecord(
			days(
				["2026-11-26", 1],
				["2026-11-28", 1],
				["2026-11-29", 1],
				["2026-11-30", 1],
			),
			"2026-11-30",
		);
		expect(s.currentDayStreak).toBe(3);
		expect(s.bestDayStreak).toBe(3);
	});

	it("주 연속 — 이번 주가 아직 비었으면 지난주까지", () => {
		// 2026-11-30 월. 지난 세 주(11/9, 11/16, 11/23 주)에 한 번씩, 그 전 11/2 주는 비었다.
		const d = days(
			["2026-10-28", 1],
			["2026-11-10", 1],
			["2026-11-21", 1],
			["2026-11-29", 1],
		);
		const s = summarizePlayRecord(d, "2026-11-30");
		expect(s.currentWeekStreak).toBe(3);
		expect(s.bestWeekStreak).toBe(3);
		// 이번 주에 나오면 하나 더
		const t = summarizePlayRecord(
			[...d, { d: "2026-12-01", g: 2 }],
			"2026-12-01",
		);
		expect(t.currentWeekStreak).toBe(4);
	});

	it("주 연속 — 지난주도 비었으면 0", () => {
		const s = summarizePlayRecord(
			days(["2026-11-10", 1], ["2026-11-17", 1]),
			"2026-11-30",
		);
		expect(s.currentWeekStreak).toBe(0);
		expect(s.bestWeekStreak).toBe(2);
	});

	it("주 연속 — 해 넘김 주(월요일이 전년)", () => {
		const s = summarizePlayRecord(
			days(["2026-12-24", 1], ["2027-01-01", 1], ["2027-01-05", 1]),
			"2027-01-05",
		);
		expect(s.currentWeekStreak).toBe(3);
	});

	it("오늘 뒤의 날·0경기·형식 오류는 버리고 같은 날은 합친다", () => {
		const s = summarizePlayRecord(
			days(
				["2026-12-05", 3],
				["2026-11-29", 0],
				["bad", 4],
				["2026-11-28", 2],
				["2026-11-28", 1],
			),
			"2026-11-30",
		);
		expect(s.totalDays).toBe(1);
		expect(s.totalGames).toBe(3);
	});
});

describe("grassLevel", () => {
	it("0, 1–2, 3–4, 5–6, 7+", () => {
		expect([0, 1, 2, 3, 4, 5, 6, 7, 13].map(grassLevel)).toEqual([
			0, 1, 1, 2, 2, 3, 3, 4, 4,
		]);
	});
});

describe("buildGrass", () => {
	it("오래된 클럽은 52주(오늘 − 52주 + 1일의 주부터)로 자른다", () => {
		const g = buildGrass([], "2026-11-30", "2024-01-01");
		// 2026-11-30(월) − 363일 = 2025-12-02(화) → 그 주 월요일 2025-12-01. 53열.
		expect(g[0].start).toBe("2025-12-01");
		expect(g.at(-1)?.start).toBe("2026-11-30");
		expect(g).toHaveLength(53);
	});

	it("클럽 첫 경기일보다 앞으로 늘리지 않는다", () => {
		const g = buildGrass(days(["2026-07-07", 6]), "2026-11-30", "2026-02-21");
		expect(g[0].start).toBe("2026-02-16");
	});

	it("clubFirstDay 가 없으면 내 첫 참여일, 그것도 없으면 최소 폭", () => {
		const a = buildGrass(days(["2026-03-04", 1]), "2026-11-30", null);
		expect(a[0].start).toBe("2026-03-02");
		const b = buildGrass([], "2026-11-30", null);
		expect(b).toHaveLength(GRASS_MIN_WEEKS);
		expect(b.at(-1)?.start).toBe("2026-11-30");
	});

	it("최소 17주는 그린다", () => {
		const g = buildGrass(days(["2026-11-20", 3]), "2026-11-30", "2026-11-15");
		expect(g).toHaveLength(GRASS_MIN_WEEKS);
	});

	it("마지막 열의 오늘 뒤 칸은 future, 단계는 경기 수로", () => {
		const g = buildGrass(
			days(["2026-11-25", 7], ["2026-11-26", 2]),
			"2026-11-26",
			null,
		);
		const last = g.at(-1);
		expect(last?.start).toBe("2026-11-23");
		expect(last?.cells.map((c) => c.future)).toEqual([
			false,
			false,
			false,
			false,
			true,
			true,
			true,
		]);
		expect(last?.cells[2]).toMatchObject({
			date: "2026-11-25",
			games: 7,
			level: 4,
		});
		expect(last?.cells[3]).toMatchObject({
			date: "2026-11-26",
			games: 2,
			level: 1,
		});
	});

	it("달이 바뀌는 열에 라벨", () => {
		const g = buildGrass([], "2026-11-30", "2026-06-01");
		const labels = g
			.filter((w) => w.monthLabel)
			.map((w) => `${w.start}:${w.monthLabel}`);
		expect(labels).toContain("2026-06-01:6월");
		expect(labels).toContain("2026-07-06:7월");
		expect(labels).toContain("2026-11-02:11월");
	});

	it("첫 열 라벨은 바로 다음에 새 달이 오면 생략", () => {
		// 2026-10-19 시작 — 10/26 주까지 10월, 11/2 주부터 11월: 첫 열 뒤 두 열 중 하나가 다른 달
		const g = buildGrass([], "2027-02-10", "2026-10-19");
		expect(g[0].start).toBe("2026-10-19");
		expect(g[0].monthLabel).toBeNull();
		expect(g[2].monthLabel).toBe("11월");
	});

	it("빈 오늘(형식 오류)은 빈 격자", () => {
		expect(buildGrass([], "nope", null)).toEqual([]);
	});
});

describe("summarizeHighlights", () => {
	it("빈 입력 — 기록 없음, 달 합계는 0", () => {
		expect(summarizeHighlights([], "2026-11-30")).toEqual({
			currentDayRun: null,
			bestDayRun: null,
			currentWeekRun: null,
			bestWeekRun: null,
			bestDay: null,
			bestMonth: null,
			thisMonth: { month: "2026-11", days: 0, games: 0 },
			lastMonth: { month: "2026-10", days: 0, games: 0 },
			months: [],
			daysSinceLast: null,
			thisWeekPlayed: false,
		});
	});

	it("최장 날 연속 — 날짜 범위, 같은 길이면 최근 줄", () => {
		const h = summarizeHighlights(
			days(
				["2026-09-01", 2],
				["2026-09-02", 2],
				["2026-09-03", 2],
				["2026-10-10", 1],
				["2026-10-11", 1],
				["2026-10-12", 1],
				["2026-11-20", 4],
			),
			"2026-11-30",
		);
		expect(h.bestDayRun).toEqual({
			length: 3,
			start: "2026-10-10",
			end: "2026-10-12",
		});
		// 어제도 오늘도 없으면 지금 이어지는 줄은 없다
		expect(h.currentDayRun).toBeNull();
	});

	it("지금 날 연속 — 오늘 기록이 없으면 어제까지", () => {
		const h = summarizeHighlights(
			days(["2026-11-27", 1], ["2026-11-28", 1], ["2026-11-29", 3]),
			"2026-11-30",
		);
		expect(h.currentDayRun).toEqual({
			length: 3,
			start: "2026-11-27",
			end: "2026-11-29",
		});
		expect(h.bestDayRun?.end).toBe("2026-11-29");
	});

	it("주 연속 — 범위는 첫 주의 첫 참여일부터 마지막 참여일까지", () => {
		// 2026-11-30 월. 11/2·11/9·11/16·11/23 주에 참여, 10/26 주는 비었다.
		const h = summarizeHighlights(
			days(
				["2026-10-20", 1],
				["2026-11-04", 2],
				["2026-11-08", 2],
				["2026-11-12", 1],
				["2026-11-21", 1],
				["2026-11-26", 1],
				["2026-11-29", 5],
			),
			"2026-11-30",
		);
		expect(h.currentWeekRun).toEqual({
			length: 4,
			start: "2026-11-04",
			end: "2026-11-29",
		});
		expect(h.bestWeekRun).toEqual(h.currentWeekRun);
	});

	it("주 연속 — 지난주도 비었으면 지금 줄은 없고, 최장은 같은 길이면 최근 줄", () => {
		const h = summarizeHighlights(
			days(
				["2026-09-07", 1],
				["2026-09-14", 1],
				["2026-10-05", 1],
				["2026-10-12", 1],
			),
			"2026-11-30",
		);
		expect(h.currentWeekRun).toBeNull();
		expect(h.bestWeekRun).toEqual({
			length: 2,
			start: "2026-10-05",
			end: "2026-10-12",
		});
	});

	it("주 연속이 한 번도 없으면 최장 1주 — 그 주의 참여일 범위", () => {
		const h = summarizeHighlights(
			days(["2026-10-06", 2], ["2026-10-08", 2], ["2026-10-29", 1]),
			"2026-11-30",
		);
		expect(h.bestWeekRun).toEqual({
			length: 1,
			start: "2026-10-29",
			end: "2026-10-29",
		});
		expect(h.currentWeekRun).toBeNull();
	});

	it("요약(summarizePlayRecord)의 연속 길이와 맞다", () => {
		const d = days(
			["2026-11-01", 2],
			["2026-11-02", 2],
			["2026-11-16", 1],
			["2026-11-23", 1],
			["2026-11-29", 1],
			["2026-11-30", 3],
		);
		const s = summarizePlayRecord(d, "2026-11-30");
		const h = summarizeHighlights(d, "2026-11-30");
		expect(h.currentDayRun?.length).toBe(s.currentDayStreak);
		expect(h.bestDayRun?.length).toBe(s.bestDayStreak);
		expect(h.currentWeekRun?.length).toBe(s.currentWeekStreak);
		expect(h.bestWeekRun?.length).toBe(s.bestWeekStreak);
	});

	it("가장 많이 뛴 날 — 같으면 최근 날", () => {
		const h = summarizeHighlights(
			days(["2026-09-03", 7], ["2026-10-01", 7], ["2026-11-02", 3]),
			"2026-11-30",
		);
		expect(h.bestDay).toEqual({ date: "2026-10-01", games: 7 });
	});

	it("가장 많이 나온 달 — 참여일, 같으면 경기 수, 그래도 같으면 최근 달", () => {
		const byGames = summarizeHighlights(
			days(
				["2026-09-01", 5],
				["2026-09-02", 5],
				["2026-10-01", 1],
				["2026-10-02", 1],
			),
			"2026-11-30",
		);
		expect(byGames.bestMonth).toEqual({ month: "2026-09", days: 2, games: 10 });
		const byRecency = summarizeHighlights(
			days(["2026-09-01", 2], ["2026-10-01", 2]),
			"2026-11-30",
		);
		expect(byRecency.bestMonth?.month).toBe("2026-10");
		expect(byRecency.months.map((m) => m.month)).toEqual([
			"2026-09",
			"2026-10",
		]);
	});

	it("이번 달·지난달 — 1월이면 지난달은 전년 12월", () => {
		const h = summarizeHighlights(
			days(
				["2026-11-30", 9],
				["2026-12-05", 3],
				["2026-12-31", 4],
				["2027-01-02", 2],
			),
			"2027-01-15",
		);
		expect(h.thisMonth).toEqual({ month: "2027-01", days: 1, games: 2 });
		expect(h.lastMonth).toEqual({ month: "2026-12", days: 2, games: 7 });
		expect(h.daysSinceLast).toBe(13);
	});

	it("오늘 뒤의 날·0경기·형식 오류는 버리고 같은 날은 합친다", () => {
		const h = summarizeHighlights(
			days(
				["2026-12-05", 9],
				["2026-11-29", 0],
				["bad", 4],
				["2026-11-28", 2],
				["2026-11-28", 1],
			),
			"2026-11-30",
		);
		expect(h.bestDay).toEqual({ date: "2026-11-28", games: 3 });
		expect(h.months).toEqual([{ month: "2026-11", days: 1, games: 3 }]);
		expect(h.daysSinceLast).toBe(2);
	});

	it("오늘 나왔으면 지난 날 수 0", () => {
		expect(
			summarizeHighlights(days(["2026-11-30", 1]), "2026-11-30").daysSinceLast,
		).toBe(0);
	});

	it("이번 주 참여 — 주는 월요일에 시작한다(어제 일요일은 지난주)", () => {
		// 2026-11-30 월 · 12-06 일 · 12-07 월
		const sunday = days(["2026-11-22", 2], ["2026-11-29", 3]);
		expect(summarizeHighlights(sunday, "2026-11-30").thisWeekPlayed).toBe(false);
		expect(summarizeHighlights(sunday, "2026-11-29").thisWeekPlayed).toBe(true);
		const monday = days(["2026-11-29", 3], ["2026-11-30", 1]);
		expect(summarizeHighlights(monday, "2026-12-06").thisWeekPlayed).toBe(true);
		expect(summarizeHighlights(monday, "2026-12-07").thisWeekPlayed).toBe(false);
	});

	it("이번 주 참여 — 오늘 뒤의 날은 치지 않는다", () => {
		const h = summarizeHighlights(
			days(["2026-11-29", 3], ["2026-12-02", 4]),
			"2026-11-30",
		);
		expect(h.thisWeekPlayed).toBe(false);
		// 이어지는 주 연속은 지난주에서 끝난 그대로
		expect(h.currentWeekRun?.end).toBe("2026-11-29");
	});
});

describe("표시 도우미", () => {
	it("kstToday — UTC 15시 넘으면 KST 다음 날", () => {
		expect(kstToday(new Date("2026-11-30T14:59:00Z"))).toBe("2026-11-30");
		expect(kstToday(new Date("2026-11-30T15:00:00Z"))).toBe("2026-12-01");
	});
	it("fullDate", () => {
		expect(fullDate("2026-07-07")).toBe("2026년 7월 7일");
	});
	it("shortDate·monthName — 올해가 아니면 해를 붙인다", () => {
		expect(shortDate("2026-09-01", "2026-11-30")).toBe("9월 1일");
		expect(shortDate("2025-12-31", "2026-01-02")).toBe("2025년 12월 31일");
		expect(monthName("2026-09", "2026-11-30")).toBe("9월");
		expect(monthName("2025-12", "2026-01-02")).toBe("2025년 12월");
	});
	it("dateRange — 같은 날·같은 달·다른 달·다른 해", () => {
		const t = "2026-11-30";
		expect(dateRange("2026-09-01", "2026-09-01", t)).toBe("9월 1일");
		expect(dateRange("2026-09-01", "2026-09-04", t)).toBe("9월 1일 ~ 4일");
		expect(dateRange("2026-09-14", "2026-10-01", t)).toBe(
			"9월 14일 ~ 10월 1일",
		);
		expect(dateRange("2025-12-29", "2026-01-02", t)).toBe(
			"2025년 12월 29일 ~ 2026년 1월 2일",
		);
	});
	it("daysAgoLabel", () => {
		expect([0, 1, 2, 25, 1200].map(daysAgoLabel)).toEqual([
			"오늘",
			"어제",
			"2일 전",
			"25일 전",
			"1,200일 전",
		]);
	});
	it("weekdayOf — 기기 시간대와 상관없이 그날의 요일", () => {
		expect(weekdayOf("2026-11-30")).toBe("월");
		expect(weekdayOf("2026-11-29")).toBe("일");
		expect(weekdayOf("nope")).toBe("");
	});
});
