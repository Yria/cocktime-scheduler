// 개인 경기 기록(내 정보 '기록' 탭) — 순수 집계. 입력은 my_play_record RPC 의 날짜별 경기 수,
// '오늘'은 호출부가 KST 'YYYY-MM-DD' 로 넘긴다(시계에 의존하지 않아 테스트가 결정적이다).
//
// 승패·등급·파트너·게임 종류(혼/남/여복)는 다루지 않는다 — 얼마나 나왔는지만 센다(2026-11-30 결정).
// 날짜 계산은 전부 UTC 자정 기준 '일 번호'로 한다. new Date('YYYY-MM-DD') 의 로컬 getter 는
// 기기 시간대에 따라 하루가 밀린다.

export interface PlayDay {
	/** 회차 날짜(KST) YYYY-MM-DD */
	d: string;
	/** 그날 내가 뛴 완료 경기 수 */
	g: number;
}

export interface PlayRecordData {
	days: PlayDay[];
	/** 클럽 전체에서 완료 경기가 처음 있었던 날. 잔디 시작 칸을 그보다 앞으로 늘리지 않는다. */
	clubFirstDay: string | null;
}

export interface PlaySummary {
	totalDays: number;
	totalGames: number;
	/** 소수 첫째 자리. 참여일 0이면 0 */
	avgGamesPerDay: number;
	thisMonthDays: number;
	thisMonthGames: number;
	/** 오늘(없으면 어제)까지 끊김 없이 나온 날 수. 둘 다 없으면 0 */
	currentDayStreak: number;
	bestDayStreak: number;
	/** 월요일 시작 주 기준 연속 참여 주 수. 이번 주(없으면 지난주)까지 */
	currentWeekStreak: number;
	bestWeekStreak: number;
	firstDay: string | null;
	lastDay: string | null;
}

export interface GrassCell {
	date: string;
	games: number;
	/** 0..4 — 0, 1–2, 3–4, 5–6, 7+ */
	level: 0 | 1 | 2 | 3 | 4;
	/** 오늘 뒤의 날(마지막 열) — 빈칸으로 그린다 */
	future: boolean;
}

export interface GrassWeek {
	/** 그 주 월요일 */
	start: string;
	/** 새 달이 시작되는 열에만 'N월' */
	monthLabel: string | null;
	/** 월 → 일 7칸 */
	cells: GrassCell[];
}

const DAY_MS = 86_400_000;
/** 잔디 최대 폭 — 오늘 포함 52주 + 1일 전까지 거슬러 간다 */
const GRASS_LOOKBACK_DAYS = 52 * 7 - 1;
/** 클럽이 막 시작했어도 이만큼은 그린다(빈 잔디가 너무 좁아 보이지 않게) */
export const GRASS_MIN_WEEKS = 17;

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'YYYY-MM-DD' → UTC 일 번호. 형식이 틀리면 NaN */
export function dayNum(ymd: string): number {
	const m = YMD.exec(ymd);
	if (!m) return Number.NaN;
	return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

/** UTC 일 번호 → 'YYYY-MM-DD' */
export function ymdOf(n: number): string {
	return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** 그 날이 속한 주(월요일 시작)의 월요일 일 번호 */
export function mondayOf(n: number): number {
	const dow = new Date(n * DAY_MS).getUTCDay(); // 0=일
	return n - ((dow + 6) % 7);
}

const kstFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" });
/** 오늘(KST) 'YYYY-MM-DD' — 화면에서 집계 함수에 넘길 '오늘'. (이 파일에서 유일하게 시계를 읽는다) */
export const kstToday = (now: Date = new Date()): string => kstFmt.format(now);

/** 'YYYY-MM-DD' → '2026년 7월 7일' */
export function fullDate(ymd: string): string {
	const [y, m, d] = ymd.split("-").map(Number);
	return `${y}년 ${m}월 ${d}일`;
}

/** 경기 수 → 잔디 단계 */
export function grassLevel(games: number): GrassCell["level"] {
	if (games <= 0) return 0;
	if (games <= 2) return 1;
	if (games <= 4) return 2;
	if (games <= 6) return 3;
	return 4;
}

/**
 * 입력 정리 — 형식이 틀린 날·0경기·오늘 뒤의 날을 버리고, 같은 날이 둘이면 합친다.
 * 반환은 일 번호 → 경기 수(오름차순 키 배열 포함).
 */
function normalize(days: PlayDay[], todayN: number) {
	const games = new Map<number, number>();
	for (const { d, g } of days) {
		const n = dayNum(d);
		const k = Math.floor(Number(g));
		if (!Number.isFinite(n) || !(k > 0) || n > todayN) continue;
		games.set(n, (games.get(n) ?? 0) + k);
	}
	const keys = [...games.keys()].sort((a, b) => a - b);
	return { games, keys };
}

/** 오름차순 정수열에서 간격 step 으로 이어진 가장 긴 줄의 길이 */
function longestRun(sorted: number[], step: number): number {
	let best = 0;
	let run = 0;
	for (let i = 0; i < sorted.length; i++) {
		run = i > 0 && sorted[i] - sorted[i - 1] === step ? run + 1 : 1;
		if (run > best) best = run;
	}
	return best;
}

/** anchor 부터 step 만큼씩 거슬러 set 에 계속 있는 개수 */
function runBackFrom(set: Set<number>, anchor: number, step: number): number {
	let n = 0;
	while (set.has(anchor - n * step)) n++;
	return n;
}

export function summarizePlayRecord(
	days: PlayDay[],
	today: string,
): PlaySummary {
	const todayN = dayNum(today);
	const { games, keys } = normalize(days, todayN);

	let totalGames = 0;
	let thisMonthDays = 0;
	let thisMonthGames = 0;
	const month = today.slice(0, 7);
	for (const n of keys) {
		const g = games.get(n) ?? 0;
		totalGames += g;
		if (ymdOf(n).slice(0, 7) === month) {
			thisMonthDays++;
			thisMonthGames += g;
		}
	}
	const totalDays = keys.length;

	// 오늘 기록이 아직 없으면(모임 전·진행 중) 어제까지 이어진 줄을 현재로 본다.
	const daySet = new Set(keys);
	const dayAnchor = daySet.has(todayN) ? todayN : todayN - 1;
	const currentDayStreak = runBackFrom(daySet, dayAnchor, 1);

	const weeks = [...new Set(keys.map(mondayOf))].sort((a, b) => a - b);
	const weekSet = new Set(weeks);
	const thisWeek = mondayOf(todayN);
	const weekAnchor = weekSet.has(thisWeek) ? thisWeek : thisWeek - 7;
	const currentWeekStreak = runBackFrom(weekSet, weekAnchor, 7);

	return {
		totalDays,
		totalGames,
		avgGamesPerDay:
			totalDays > 0 ? Math.round((totalGames / totalDays) * 10) / 10 : 0,
		thisMonthDays,
		thisMonthGames,
		currentDayStreak,
		bestDayStreak: longestRun(keys, 1),
		currentWeekStreak,
		bestWeekStreak: longestRun(weeks, 7),
		firstDay: totalDays > 0 ? ymdOf(keys[0]) : null,
		lastDay: totalDays > 0 ? ymdOf(keys[keys.length - 1]) : null,
	};
}

// ── 하이라이트(연속 기록의 날짜 범위 · 최고 기록 · 달 비교) ─────────────────────────

/** 이어진 참여 한 줄 — 길이(일 또는 주)와 그 줄의 첫·마지막 참여일 */
export interface PlayRun {
	length: number;
	start: string;
	end: string;
}

export interface MonthTotal {
	/** 'YYYY-MM' */
	month: string;
	days: number;
	games: number;
}

export interface PlayHighlights {
	/** 오늘(없으면 어제)까지 이어진 날 연속. 둘 다 없으면 null */
	currentDayRun: PlayRun | null;
	/** 가장 긴 날 연속 — 길이가 같으면 최근 것 */
	bestDayRun: PlayRun | null;
	/** 이번 주(없으면 지난주)까지 이어진 주 연속. start = 첫 주의 첫 참여일, end = 마지막 참여일 */
	currentWeekRun: PlayRun | null;
	/** 가장 긴 주 연속 — 길이가 같으면 최근 것 */
	bestWeekRun: PlayRun | null;
	/** 경기를 가장 많이 한 날 — 같으면 최근 날 */
	bestDay: { date: string; games: number } | null;
	/** 가장 많이 나온 달 — 같으면 경기 수, 그래도 같으면 최근 달 */
	bestMonth: MonthTotal | null;
	thisMonth: MonthTotal;
	/** 오늘이 속한 달의 바로 전달(1월이면 전년 12월) */
	lastMonth: MonthTotal;
	/** 참여가 있었던 달만, 오름차순 */
	months: MonthTotal[];
	/** 마지막 참여일부터 오늘까지 지난 날 수. 오늘 나왔으면 0, 기록이 없으면 null */
	daysSinceLast: number | null;
	/** 이번 주(오늘이 속한 월~일)에 나온 날이 있는가 — '이번 주에도 나오면 N주 연속' 안내를 가른다 */
	thisWeekPlayed: boolean;
}

/** 'YYYY-MM' 의 전달 */
function prevMonth(ym: string): string {
	const [y, m] = ym.split("-").map(Number);
	return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/**
 * 오름차순 키를 간격 step 으로 이어진 줄들로 묶는다. 각 줄 = [첫 키, 마지막 키].
 * (keys 는 날 번호 또는 주의 월요일 번호)
 */
function runsOf(sorted: number[], step: number): [number, number][] {
	const out: [number, number][] = [];
	for (const k of sorted) {
		const last = out.at(-1);
		if (last && k - last[1] === step) last[1] = k;
		else out.push([k, k]);
	}
	return out;
}

/**
 * 기록 탭 하이라이트 — summarizePlayRecord 와 같은 입력 정리 규칙(형식 오류·0경기·오늘 뒤 버림, 같은 날 합침).
 * 연속 기록마다 날짜 범위를 함께 돌려줘 화면이 '최장 4일 · 9월 1일 ~ 4일'처럼 근거를 보일 수 있게 한다.
 */
export function summarizeHighlights(
	days: PlayDay[],
	today: string,
): PlayHighlights {
	const todayN = dayNum(today);
	const thisYm = today.slice(0, 7);
	const empty = (month: string): MonthTotal => ({ month, days: 0, games: 0 });
	const out: PlayHighlights = {
		currentDayRun: null,
		bestDayRun: null,
		currentWeekRun: null,
		bestWeekRun: null,
		bestDay: null,
		bestMonth: null,
		thisMonth: empty(thisYm),
		lastMonth: empty(prevMonth(thisYm)),
		months: [],
		daysSinceLast: null,
		thisWeekPlayed: false,
	};
	if (!Number.isFinite(todayN)) return out;
	const { games, keys } = normalize(days, todayN);
	if (keys.length === 0) return out;

	// 날 연속 — 같은 길이면 뒤(최근) 줄이 이긴다.
	const dayRuns = runsOf(keys, 1);
	const toDayRun = ([a, b]: [number, number]): PlayRun => ({
		length: b - a + 1,
		start: ymdOf(a),
		end: ymdOf(b),
	});
	let bestD = dayRuns[0];
	for (const r of dayRuns) if (r[1] - r[0] >= bestD[1] - bestD[0]) bestD = r;
	out.bestDayRun = toDayRun(bestD);
	const lastD = dayRuns[dayRuns.length - 1];
	if (lastD[1] === todayN || lastD[1] === todayN - 1)
		out.currentDayRun = toDayRun(lastD);

	// 주 연속 — 주의 첫·마지막 참여일을 기억해 범위를 실제 참여일로 말한다.
	const weekFirst = new Map<number, number>();
	const weekLast = new Map<number, number>();
	for (const n of keys) {
		const w = mondayOf(n);
		if (!weekFirst.has(w)) weekFirst.set(w, n);
		weekLast.set(w, n);
	}
	const weekRuns = runsOf([...weekFirst.keys()], 7);
	const toWeekRun = ([a, b]: [number, number]): PlayRun => ({
		length: (b - a) / 7 + 1,
		start: ymdOf(weekFirst.get(a) ?? a),
		end: ymdOf(weekLast.get(b) ?? b),
	});
	let bestW = weekRuns[0];
	for (const r of weekRuns) if (r[1] - r[0] >= bestW[1] - bestW[0]) bestW = r;
	out.bestWeekRun = toWeekRun(bestW);
	const thisWeek = mondayOf(todayN);
	const lastW = weekRuns[weekRuns.length - 1];
	if (lastW[1] === thisWeek || lastW[1] === thisWeek - 7)
		out.currentWeekRun = toWeekRun(lastW);

	// 최고의 날 · 달별 합계
	const months = new Map<string, MonthTotal>();
	for (const n of keys) {
		const g = games.get(n) ?? 0;
		if (!out.bestDay || g >= out.bestDay.games)
			out.bestDay = { date: ymdOf(n), games: g };
		const ym = ymdOf(n).slice(0, 7);
		const m = months.get(ym) ?? empty(ym);
		m.days++;
		m.games += g;
		months.set(ym, m);
	}
	// 달은 오름차순으로 들어왔다 — 같은 값이면 뒤(최근) 달이 이긴다.
	for (const m of months.values()) {
		const b = out.bestMonth;
		if (!b || m.days > b.days || (m.days === b.days && m.games >= b.games))
			out.bestMonth = { ...m };
	}
	out.months = [...months.values()].map((m) => ({ ...m }));
	out.thisMonth = { ...(months.get(thisYm) ?? empty(thisYm)) };
	const lastYm = prevMonth(thisYm);
	out.lastMonth = { ...(months.get(lastYm) ?? empty(lastYm)) };
	out.daysSinceLast = todayN - keys[keys.length - 1];
	out.thisWeekPlayed = mondayOf(keys[keys.length - 1]) === thisWeek;
	return out;
}

// ── 표시 도우미 ────────────────────────────────────────────────────────────────

const WEEKDAYS = "일월화수목금토";

/** 'YYYY-MM-DD' → 요일 한 글자('일'…'토'). 문자열에서 바로 계산한다(기기 시간대 영향 없음) */
export function weekdayOf(ymd: string): string {
	const n = dayNum(ymd);
	return Number.isFinite(n) ? WEEKDAYS[new Date(n * DAY_MS).getUTCDay()] : "";
}

/** 'YYYY-MM-DD' → '9월 1일'. today 와 해가 다르면 '2025년 9월 1일' */
export function shortDate(ymd: string, today: string): string {
	const [y, m, d] = ymd.split("-").map(Number);
	const md = `${m}월 ${d}일`;
	return ymd.slice(0, 4) === today.slice(0, 4) ? md : `${y}년 ${md}`;
}

/** 지난 날 수 → '오늘' · '어제' · 'N일 전' */
export function daysAgoLabel(n: number): string {
	if (n <= 0) return "오늘";
	if (n === 1) return "어제";
	return `${n.toLocaleString("ko-KR")}일 전`;
}

/** 'YYYY-MM' → '9월'. today 와 해가 다르면 '2025년 9월' */
export function monthName(ym: string, today: string): string {
	const [y, m] = ym.split("-").map(Number);
	return ym.slice(0, 4) === today.slice(0, 4) ? `${m}월` : `${y}년 ${m}월`;
}

/**
 * 날짜 범위 → '9월 1일 ~ 4일'(같은 달) · '9월 14일 ~ 10월 1일' · 해가 다르면 양쪽에 해.
 * 같은 날이면 날짜 하나.
 */
export function dateRange(start: string, end: string, today: string): string {
	if (start === end) return shortDate(start, today);
	if (start.slice(0, 4) !== end.slice(0, 4)) {
		return `${fullDate(start)} ~ ${fullDate(end)}`;
	}
	const head = shortDate(start, today);
	if (start.slice(0, 7) === end.slice(0, 7))
		return `${head} ~ ${Number(end.slice(8, 10))}일`;
	const [, m, d] = end.split("-").map(Number);
	return `${head} ~ ${m}월 ${d}일`;
}

/**
 * 잔디 격자 — 열 = 주(월요일 시작), 행 = 월…일.
 * 시작 = max(오늘 − 52주 + 1일, 클럽 첫 경기일 ?? 내 첫 참여일 ?? 오늘)이 속한 주의 월요일.
 * 다만 최소 GRASS_MIN_WEEKS 주는 그린다. 끝 = 오늘이 속한 주(오늘 뒤 칸은 future).
 */
export function buildGrass(
	days: PlayDay[],
	today: string,
	clubFirstDay: string | null,
): GrassWeek[] {
	const todayN = dayNum(today);
	if (!Number.isFinite(todayN)) return [];
	const { games, keys } = normalize(days, todayN);

	const origin = [clubFirstDay, keys.length ? ymdOf(keys[0]) : null]
		.map((s) => (s == null ? Number.NaN : dayNum(s)))
		.find((n) => Number.isFinite(n) && n <= todayN);
	const anchor = Math.max(todayN - GRASS_LOOKBACK_DAYS, origin ?? todayN);
	const endMon = mondayOf(todayN);
	const startMon = Math.min(
		mondayOf(anchor),
		endMon - (GRASS_MIN_WEEKS - 1) * 7,
	);

	const out: GrassWeek[] = [];
	let prevMonth = -1;
	for (let mon = startMon; mon <= endMon; mon += 7) {
		const cells: GrassCell[] = [];
		for (let i = 0; i < 7; i++) {
			const n = mon + i;
			const g = games.get(n) ?? 0;
			cells.push({
				date: ymdOf(n),
				games: g,
				level: grassLevel(g),
				future: n > todayN,
			});
		}
		// 월요일의 달이 바뀌는 열에 라벨. 첫 열은 뒤 두 열도 같은 달일 때만 붙인다 —
		// 바로 다음 열에 새 달 라벨이 오면 두 라벨이 겹친다.
		const month = new Date(mon * DAY_MS).getUTCMonth();
		let monthLabel: string | null = null;
		if (out.length === 0) {
			const nextMonth = new Date((mon + 7) * DAY_MS).getUTCMonth();
			if (
				nextMonth === month &&
				new Date((mon + 14) * DAY_MS).getUTCMonth() === month
			)
				monthLabel = `${month + 1}월`;
		} else if (month !== prevMonth) {
			monthLabel = `${month + 1}월`;
		}
		prevMonth = month;
		out.push({ start: ymdOf(mon), monthLabel, cells });
	}
	return out;
}
