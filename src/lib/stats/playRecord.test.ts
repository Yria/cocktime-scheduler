import { describe, expect, it } from "vitest";
import {
	buildGrass,
	dayNum,
	fullDate,
	GRASS_MIN_WEEKS,
	grassLevel,
	kstToday,
	mondayOf,
	type PlayDay,
	summarizePlayRecord,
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

describe("표시 도우미", () => {
	it("kstToday — UTC 15시 넘으면 KST 다음 날", () => {
		expect(kstToday(new Date("2026-11-30T14:59:00Z"))).toBe("2026-11-30");
		expect(kstToday(new Date("2026-11-30T15:00:00Z"))).toBe("2026-12-01");
	});
	it("fullDate", () => {
		expect(fullDate("2026-07-07")).toBe("2026년 7월 7일");
	});
});
