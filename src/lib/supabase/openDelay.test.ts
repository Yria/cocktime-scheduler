import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	OPEN_DELAY_CANCEL_LEAD_MIN,
	OPEN_DELAY_EFFECTIVE_FROM,
	OPEN_DELAY_MINUTES,
	activeDelay,
	parseOpenDelayStatus,
	parseSessionStrikes,
	revealAtMs,
	upcomingDelay,
} from "../schedule/openDelay";

// 늦은 취소·노쇼 → 일요일 공개 신청 지연(20261217000000)을 실제 트리거·실제 join_session 위에서 돌린다.
// 프로덕션 join_session(20261012020000)을 먼저 올리고 새 마이그레이션 두 개(20261217000000 → 범위 정정 20261218000000)를
// 각각 **두 번** 적용한다(재적용 안전). 기록은 대관비 없는 회차에서만 생기고, 신청 지연은 그 주의 모든 정기 회차에 걸린다.
// 시각은 open_delay_now() 를 GUC 로 바꿔 고정한다 — 마이그레이션이 now() 를 직접 부르지 않는다는 전제를 함께 검증한다.
// 참여 판정(wait_points_joined)·부과 없음 판정(session_op_free)·카운터(session_counter_sync)는 실제 정의를 복사하고,
// join_session 의 만석 분기 의존(운영진·신규·티켓)은 이 테스트가 타지 않으므로 고정값 스텁이다.

const read = (name: string) =>
	readFileSync(
		new URL(`../../../supabase/migrations/${name}`, import.meta.url),
		"utf8",
	);
const MIGRATION = "20261217000000_open_delay_strikes.sql";
/** 신청 지연 범위 정정 — 대관비 회차도 막는다(기록 범위는 그대로). */
const SCOPE_FIX = "20261218000000_open_delay_all_sessions.sql";
/** 운영진 회차 목록 RPC — 일정 관리 회차 시트의 [면제] 목록용(규칙은 그대로). */
const SESSION_LIST = "20261223000000_open_delay_session_strikes.sql";
const PROD_JOIN = "20261012020000_join_session_lock_timeout.sql";
const uid = (n: number) =>
	`00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
let db: PGlite;

function extract(file: string, name: string) {
	const source = read(file);
	const start = source.indexOf(`create or replace function public.${name}(`);
	if (start < 0) throw Error(name);
	return source.slice(start, source.indexOf("\n$$;", start) + 4);
}

/** 파일에서 join_session 정의(CREATE … $function$;)만 잘라 낸다. */
function joinSessionText(file: string) {
	const source = read(file);
	const start = source.indexOf(
		"CREATE OR REPLACE FUNCTION public.join_session(",
	);
	if (start < 0) throw Error(file);
	const end = source.indexOf("$function$;", start) + "$function$;".length;
	return source.slice(start, end);
}

// 회원 번호
const ADMIN = 90;
const GUEST = 50;
const INACTIVE = 60;

// 회차 — 스트라이크가 생기는 주(공개 2027-01-03 18:00 에 반영)
const WED = 1; // 2026-12-30(수) 18:00, 대관비 없음
const WED_PAID = 2; // 같은 시각, 대관비 장소
const PRE = 3; // 2026-12-18(금) 18:00 — 시행일 전
const NOSCHED = 4; // 시각 없음
const MON_FIRST = 6; // 2026-12-21(월) 18:00 — 시행일 당일
// 회차 — 2027-01-03 18:00 공개로 열리는 주
const MON = 10; // 2027-01-04(월) 18:00, 대관비 없음 → 지연 대상
const MON_PAID = 11; // 같은 시각, 대관비 장소 → 지연 대상(페널티는 모든 정기 회차)
const SUN_SAME = 12; // 2027-01-03(일) 19:00 — 공개 당일(이미 열려 있던 주) → 대상 아님
const SUN_NEXT = 13; // 2027-01-10(일) 18:00 — R일+7 → 대상
const MON_AFTER = 14; // 2027-01-11(월) — R일+8 → 대상 아님
const TUE_CANCELLED = 15; // 2027-01-05(화), 운영진 취소 → 대상 아님
const NOPLACE = 16; // 2027-01-06(수), 장소 없음 → 대상
const ONEOFF = 17; // 2027-01-05(화), 수동 추가 일회성(만든 즉시 열림) → 대상 아님

const kst = (local: string) => `${local}+09:00`;
const R = kst("2027-01-03T18:00:00");
const UNTIL = kst("2027-01-03T19:00:00");

const FIXTURE = `
create role anon; create role authenticated;

create table members (
	id uuid primary key, name text not null default '회원', gender text default 'M',
	skills jsonb not null default '{"grade":5}', is_guest boolean not null default false,
	is_active boolean not null default true
);
create table places (id bigint primary key, charges_court_fee boolean not null default false);
create table sessions (
	id bigint primary key, status text not null default 'open',
	scheduled_at timestamptz, ends_at timestamptz, capacity int,
	place_id bigint references places(id), cock_check_enabled boolean not null default false,
	recurring_schedule_id bigint
);
create sequence attendance_position_seq;
create table attendances (
	session_id bigint not null references sessions(id) on delete cascade,
	member_id uuid not null references members(id),
	status text not null, position bigint default nextval('attendance_position_seq'), invited_by uuid,
	requested_at timestamptz default now(), confirmed_at timestamptz, cancelled_at timestamptz,
	updated_at timestamptz default now(), late_minutes int not null default 0,
	capacity_exempt boolean not null default false, exempt_reason text,
	primary key (session_id, member_id)
);
create table session_counters (session_id bigint primary key, confirmed_count int not null default 0);
create table session_players (
	id bigserial primary key,
	session_id bigint not null references sessions(id) on delete cascade,
	player_id text, member_id uuid, name text, gender text, skills jsonb, status text,
	wait_since timestamptz, cock_checked boolean not null default false,
	unique (session_id, player_id)
);

create function current_member_id() returns uuid language sql stable
	as $$ select nullif(current_setting('test.member', true), '')::uuid $$;
create function is_admin() returns boolean language sql stable
	as $$ select coalesce(nullif(current_setting('test.admin', true), '')::boolean, false) $$;

-- join_session 만석 분기의 의존 — 이 테스트는 정원 여유 분기만 타므로 고정값이다.
create function is_operator(uuid) returns boolean language sql as $$ select false $$;
create function operator_freepass_limit(int) returns int language sql as $$ select 2 $$;
create function session_newbie_grace(bigint, uuid) returns boolean language sql as $$ select false $$;
create function newbie_freepass_used(bigint) returns int language sql as $$ select 0 $$;
create function newbie_freepass_limit() returns int language sql as $$ select 2 $$;
create function wait_ticket_session_used(bigint) returns int language sql as $$ select 0 $$;
create function wait_ticket_session_cap() returns int language sql as $$ select 2 $$;
create function wait_ticket_cost() returns int language sql as $$ select 7 $$;
create function wait_points_recount(uuid) returns int language sql as $$ select 7 $$;
create function wait_points_write(uuid, bigint, text, int, jsonb) returns void language sql as $$ select $$;
`;

// open_delay_now() 를 GUC 로 고정한다. 마이그레이션을 다시 적용하면 now() 로 돌아가므로 그 뒤에 덮어쓴다.
const PIN_NOW = `
create or replace function public.open_delay_now() returns timestamptz
	language sql stable set search_path = ''
	as $$ select coalesce(nullif(current_setting('test.now', true), '')::timestamptz, now()) $$;
`;

async function scalar<T = unknown>(
	sql: string,
	params: unknown[] = [],
): Promise<T> {
	return Object.values(
		(await db.query<Record<string, T>>(sql, params)).rows[0],
	)[0];
}

/** 실패가 기대되는 문장 — 트랜잭션이 깨지지 않게 세이브포인트로 감싼다. */
async function expectError(
	sql: string,
	params: unknown[],
	message: string,
): Promise<{ message: string; detail?: string }> {
	await db.exec("savepoint expected_failure");
	let caught: { message: string; detail?: string } | null = null;
	try {
		await db.query(sql, params);
	} catch (e) {
		caught = e as { message: string; detail?: string };
	}
	await db.exec("rollback to savepoint expected_failure");
	expect(caught?.message).toBe(message);
	return caught as { message: string; detail?: string };
}

const setNow = (at: string) =>
	db.query("select set_config('test.now', $1, false)", [at]);
const login = (n: number | null) =>
	db.query("select set_config('test.member', $1, false)", [
		n === null ? "" : uid(n),
	]);
const setAdmin = (on: boolean) =>
	db.query("select set_config('test.admin', $1, false)", [String(on)]);

async function member(
	n: number,
	opts: { guest?: boolean; active?: boolean } = {},
) {
	await db.query(
		"insert into members(id, is_guest, is_active) values ($1, $2, $3)",
		[uid(n), opts.guest ?? false, opts.active ?? true],
	);
}

async function attend(
	n: number,
	session: number,
	status = "confirmed",
	opts: { confirmedAt?: string | null; invitedBy?: number } = {},
) {
	const confirmedAt =
		opts.confirmedAt === undefined
			? status === "confirmed"
				? kst("2026-12-29T12:00:00")
				: null
			: opts.confirmedAt;
	await db.query(
		`insert into attendances(session_id, member_id, status, confirmed_at, invited_by)
		values ($1, $2, $3, $4, $5)`,
		[
			session,
			uid(n),
			status,
			confirmedAt,
			opts.invitedBy ? uid(opts.invitedBy) : null,
		],
	);
}

/** 취소 — 호출자(by)를 바꿔 본인 취소/운영진 취소를 흉내 낸다. 트리거는 상태 변화만 본다. */
async function cancel(
	n: number,
	session: number,
	at: string,
	by: number | null = n,
) {
	await setNow(at);
	await login(by);
	await db.query(
		`update attendances set status = 'cancelled', cancelled_at = $3
		where session_id = $1 and member_id = $2`,
		[session, uid(n), at],
	);
}

/**
 * 정원 외 늦참 진입 — set_late_minutes 의 confirmed/waitlisted → late_pool 갱신과 같은 모양
 * (status 와 confirmed_at=null 만 바꾼다). 실제 함수는 종료 가드에 진짜 now() 를 써서 날짜가 고정된
 * 이 픽스처에서는 언젠가 'session ended' 로 깨지므로, 트리거가 보는 상태 변화만 재현한다.
 */
async function toLatePool(n: number, session: number, at: string) {
	await setNow(at);
	await login(n);
	await db.query(
		`update attendances set status = 'late_pool', confirmed_at = null, late_minutes = 150
		where session_id = $1 and member_id = $2`,
		[session, uid(n)],
	);
}

const strikes = (n?: number) =>
	db
		.query<{
			member: string;
			session_id: number;
			kind: string;
			event_at: string;
			session_at: string | null;
		}>(
			`select member_id::text as member, session_id::int as session_id, kind,
				open_delay_iso(event_at) as event_at, open_delay_iso(session_at) as session_at
			from open_delay_strikes
			where $1::uuid is null or member_id = $1
			order by id`,
			[n === undefined ? null : uid(n)],
		)
		.then((r) => r.rows);

async function seedStrike(
	n: number,
	session: number,
	eventAt: string,
	kind = "late_cancel",
) {
	return scalar<number>(
		`insert into open_delay_strikes(member_id, session_id, kind, event_at, session_at)
		select $1, $2, $3, $4, scheduled_at from sessions where id = $2
		returning id::int`,
		[uid(n), session, kind, eventAt],
	);
}

async function until(n: number, session: number, at: string) {
	await setNow(at);
	return scalar<string | null>(
		"select open_delay_iso(open_delay_until($1, $2))",
		[uid(n), session],
	);
}

async function myStatus(n: number, at: string) {
	await setNow(at);
	await login(n);
	return scalar<Record<string, unknown>>("select open_delay_my_status()");
}

const setStatus = (session: number, status: string) =>
	db.query("update sessions set status = $1 where id = $2", [status, session]);
const board = (
	session: number,
	members: number[],
	opts: { cockChecked?: boolean } = {},
) =>
	db.query(
		`insert into session_players(session_id, player_id, member_id, cock_checked)
		select $1, x::text, x, $3 from unnest($2::uuid[]) x`,
		[session, members.map(uid), opts.cockChecked ?? false],
	);

beforeAll(async () => {
	db = new PGlite();
	await db.exec(FIXTURE);
	await db.exec(
		extract("20260726110000_operator_freepass_capacity.sql", "session_op_free"),
	);
	await db.exec(
		extract(
			"20260929010000_wait_points_cock_check_participation.sql",
			"wait_points_joined",
		),
	);
	await db.exec(
		extract("20260903010000_newbie_capacity_exempt.sql", "session_counter_sync"),
	);
	await db.exec(read(PROD_JOIN));
	const migration = read(MIGRATION);
	await db.exec(migration);
	await db.exec(migration); // 재적용 안전
	const scopeFix = read(SCOPE_FIX);
	await db.exec(scopeFix);
	await db.exec(scopeFix); // 재적용 안전
	const sessionList = read(SESSION_LIST);
	await db.exec(sessionList);
	await db.exec(sessionList); // 재적용 안전
	await db.exec(PIN_NOW);
}, 30000);

afterAll(async () => {
	await db?.close();
});

beforeEach(async () => {
	await db.exec("begin");
	await db.exec(`
		insert into places values (1, false), (2, true);
		insert into sessions(id, status, scheduled_at, place_id, recurring_schedule_id) values
			(${WED},           'open',      '2026-12-30T18:00:00+09', 1,    1),
			(${WED_PAID},      'open',      '2026-12-30T18:00:00+09', 2,    2),
			(${PRE},           'open',      '2026-12-18T18:00:00+09', 1,    1),
			(${NOSCHED},       'open',      null,                     1,    1),
			(${MON_FIRST},     'open',      '2026-12-21T18:00:00+09', 1,    1),
			(${MON},           'open',      '2027-01-04T18:00:00+09', 1,    1),
			(${MON_PAID},      'open',      '2027-01-04T18:00:00+09', 2,    2),
			(${SUN_SAME},      'open',      '2027-01-03T19:00:00+09', 1,    1),
			(${SUN_NEXT},      'open',      '2027-01-10T18:00:00+09', 1,    1),
			(${MON_AFTER},     'open',      '2027-01-11T18:00:00+09', 1,    1),
			(${TUE_CANCELLED}, 'cancelled', '2027-01-05T18:00:00+09', 1,    1),
			(${NOPLACE},       'open',      '2027-01-06T18:00:00+09', null, 1),
			(${ONEOFF},        'open',      '2027-01-05T18:00:00+09', 1,    null);
	`);
	for (const n of [1, 2, 3, 4, 5, 6, ADMIN]) await member(n);
	await member(GUEST, { guest: true });
	await member(INACTIVE, { active: false });
	await setAdmin(false);
	await login(null);
	await setNow("");
});

afterEach(async () => {
	await db.exec("rollback");
});

describe("마이그레이션 형태", () => {
	it("두 번 적용해도 트리거·정책·제약이 하나씩이고 join_session 오버로드가 생기지 않는다", async () => {
		expect(
			await scalar(
				`select count(*)::int from pg_trigger
				where tgname in ('trg_attendance_open_delay_on_cancel', 'trg_session_open_delay_on_close')`,
			),
		).toBe(2);
		expect(
			await scalar(
				"select count(*)::int from pg_policy where polrelid = 'open_delay_strikes'::regclass",
			),
		).toBe(1);
		expect(
			await scalar(
				`select count(*)::int from pg_constraint
				where conrelid = 'open_delay_strikes'::regclass and contype in ('u', 'c')`,
			),
		).toBe(2);
		// 오버로드가 생기면 PostgREST 가 후보를 못 골라 신청 전체가 죽는다.
		expect(
			await scalar("select count(*)::int from pg_proc where proname = 'join_session'"),
		).toBe(1);
		expect(
			await scalar(
				`select pg_get_function_identity_arguments('join_session'::regproc)`,
			),
		).toBe("p_session_id bigint, p_use_ticket boolean");
	});

	it("마이그레이션은 무엇보다 먼저 lock_timeout 5s 를 건다(막히면 깨끗이 실패 — 저장소 관례)", () => {
		const source = read(MIGRATION);
		const set = source.indexOf("set local lock_timeout = '5s';");
		expect(set).toBeGreaterThan(-1);
		expect(set).toBeLessThan(source.indexOf("create table if not exists public.open_delay_strikes"));
	});

	it("범위 정정 마이그레이션도 먼저 lock_timeout 5s 를 걸고, 기록 트리거·join_session 은 건드리지 않는다", () => {
		const source = read(SCOPE_FIX);
		const set = source.indexOf("set local lock_timeout = '5s';");
		expect(set).toBeGreaterThan(-1);
		expect(set).toBeLessThan(source.indexOf("create or replace function"));
		// 바꾸는 함수는 범위 판정 하나뿐 — 기록(트리거)·가드(join_session) 정의를 다시 쓰지 않는다.
		expect(source.match(/create or replace function public\.(\w+)/g)).toEqual([
			"create or replace function public.open_delay_session_in_scope",
		]);
	});

	it("범위 판정은 장소(대관비)를 보지 않는다 — 기록 트리거는 여전히 session_op_free 로 가른다", async () => {
		const scope = await scalar<string>(
			"select prosrc from pg_proc where proname = 'open_delay_session_in_scope'",
		);
		expect(scope).not.toContain("session_op_free");
		for (const fn of ["trg_attendance_open_delay_on_cancel", "trg_session_open_delay_on_close"]) {
			const src = await scalar<string>("select prosrc from pg_proc where proname = $1", [fn]);
			expect(src).toContain("session_op_free");
		}
	});

	it("join_session 은 lock_timeout 2s · search_path '' 를 유지한다", async () => {
		const config = await scalar<string[]>(
			"select proconfig from pg_proc where proname = 'join_session'",
		);
		expect(config).toContain("lock_timeout=2s");
		expect(config).toContain('search_path=""');
	});

	it("join_session 본문은 선언 한 줄과 가드 블록을 빼면 프로덕션(20261012020000)과 글자 그대로 같다", () => {
		const mine = joinSessionText(MIGRATION);
		const stripped = mine
			.replace(/\t-- ── 늦은 취소·노쇼 →[\s\S]*?\t-- ── \/늦은 취소·노쇼 ──\n\n/, "")
			.replace(/\tv_delay_until {2}timestamptz;[^\n]*\n/, "");
		expect(stripped).not.toBe(mine);
		expect(stripped).toBe(joinSessionText(PROD_JOIN));
		// 가드는 카운터 잠금(session_counter_sync) 전에 있어야 한다.
		expect(mine.indexOf("open_delay_until(")).toBeGreaterThan(
			mine.indexOf("raise exception 'session ended'"),
		);
		expect(mine.indexOf("open_delay_until(")).toBeLessThan(
			mine.indexOf("public.session_counter_sync(p_session_id)"),
		);
	});

	it("권한: 상태·면제 RPC 와 join_session 만 authenticated 가 부를 수 있고, 테이블은 select 만 열린다", async () => {
		const can = (role: string, fn: string) =>
			scalar<boolean>("select has_function_privilege($1, $2, 'execute')", [
				role,
				fn,
			]);
		for (const fn of [
			"open_delay_my_status()",
			"open_delay_waive(bigint, text)",
			"open_delay_session_strikes(bigint)",
			"join_session(bigint, boolean)",
		]) {
			expect(await can("authenticated", fn)).toBe(true);
			expect(await can("anon", fn)).toBe(false);
		}
		for (const fn of [
			"open_delay_until(uuid, bigint)",
			"open_delay_now()",
			"open_delay_reveal_at(timestamptz)",
			"open_delay_strike_counts(open_delay_strikes)",
			"open_delay_session_in_scope(bigint, timestamptz)",
			"open_delay_strike_list(uuid, timestamptz, timestamptz)",
			"trg_attendance_open_delay_on_cancel()",
			"trg_session_open_delay_on_close()",
		]) {
			expect(await can("authenticated", fn)).toBe(false);
			expect(await can("anon", fn)).toBe(false);
		}
		const tablePriv = (role: string, priv: string) =>
			scalar<boolean>("select has_table_privilege($1, 'open_delay_strikes', $2)", [
				role,
				priv,
			]);
		expect(await tablePriv("authenticated", "select")).toBe(true);
		for (const priv of ["insert", "update", "delete"])
			expect(await tablePriv("authenticated", priv)).toBe(false);
		expect(await tablePriv("anon", "select")).toBe(false);
	});

	it("RLS: 회원은 자기 기록만, 운영진은 전부 본다", async () => {
		await seedStrike(1, WED, kst("2026-12-30T17:30:00"));
		await seedStrike(2, WED, kst("2026-12-30T17:30:00"));
		await login(1);
		await db.exec("set local role authenticated");
		expect(await scalar("select count(*)::int from open_delay_strikes")).toBe(1);
		await setAdmin(true);
		expect(await scalar("select count(*)::int from open_delay_strikes")).toBe(2);
		await db.exec("reset role");
	});
});

describe("늦은 취소 기록(attendances confirmed → cancelled)", () => {
	it("시작 1시간 전 경계: 16:59:59 취소는 기록 없음, 17:00:00 취소부터 기록", async () => {
		await attend(1, WED);
		await attend(2, WED);
		await cancel(1, WED, kst("2026-12-30T16:59:59"));
		await cancel(2, WED, kst("2026-12-30T17:00:00"));
		expect(await strikes(1)).toEqual([]);
		expect(await strikes(2)).toEqual([
			{
				member: uid(2),
				session_id: WED,
				kind: "late_cancel",
				event_at: kst("2026-12-30T17:00:00"),
				session_at: kst("2026-12-30T18:00:00"),
			},
		]);
	});

	it("시작 뒤·종료 뒤 취소도 늦은 취소다", async () => {
		await attend(1, WED);
		await attend(2, WED);
		await cancel(1, WED, kst("2026-12-30T19:30:00"));
		await cancel(2, WED, kst("2026-12-31T09:00:00"));
		expect((await strikes(1)).map((s) => s.event_at)).toEqual([
			kst("2026-12-30T19:30:00"),
		]);
		expect((await strikes(2)).map((s) => s.event_at)).toEqual([
			kst("2026-12-31T09:00:00"),
		]);
	});

	it("확정 유예: 확정된 지 1시간 미만이면 제외, 정확히 1시간부터 기록, confirmed_at 없으면 제외", async () => {
		await attend(1, WED, "confirmed", { confirmedAt: kst("2026-12-30T16:30:00") });
		await attend(2, WED, "confirmed", { confirmedAt: kst("2026-12-30T16:30:00") });
		await attend(3, WED, "confirmed", { confirmedAt: null });
		await cancel(1, WED, kst("2026-12-30T17:29:59"));
		await cancel(2, WED, kst("2026-12-30T17:30:00"));
		await cancel(3, WED, kst("2026-12-30T17:30:00"));
		expect(await strikes(1)).toEqual([]);
		expect(await strikes(2)).toHaveLength(1);
		expect(await strikes(3)).toEqual([]);
	});

	it("대기·(처음부터) 늦참 풀 취소는 정원 자리를 쥐지 않았으므로 제외", async () => {
		await attend(1, WED, "waitlisted");
		await attend(2, WED, "late_pool");
		await cancel(1, WED, kst("2026-12-30T17:30:00"));
		await cancel(2, WED, kst("2026-12-30T17:30:00"));
		expect(await strikes()).toEqual([]);
	});

	it("확정 → 정원 외 늦참 전환도 시작 1시간 전부터는 늦은 취소(자리 반납 = 취소와 같은 일)", async () => {
		await attend(1, WED);
		await attend(2, WED);
		await attend(3, WED, "waitlisted");
		await toLatePool(1, WED, kst("2026-12-30T16:59:59")); // 컷오프 전 전환 — 남의 자리를 막지 않았다
		await toLatePool(2, WED, kst("2026-12-30T17:30:00"));
		await toLatePool(3, WED, kst("2026-12-30T17:30:00")); // 대기 → 늦참은 자리를 쥐지 않았다
		expect(await strikes()).toEqual([
			{
				member: uid(2),
				session_id: WED,
				kind: "late_cancel",
				event_at: kst("2026-12-30T17:30:00"),
				session_at: kst("2026-12-30T18:00:00"),
			},
		]);
		// 늦참으로 옮긴 뒤 취소해도 두 번 기록하지 않고, 컷오프 전에 옮겨 둔 1번의 취소는 그대로 제외.
		await cancel(1, WED, kst("2026-12-30T17:40:00"));
		await cancel(2, WED, kst("2026-12-30T17:40:00"));
		expect((await strikes()).map((s) => s.member)).toEqual([uid(2)]);
	});

	it("늦참 전환에도 확정 유예(1시간)가 그대로 적용된다", async () => {
		await attend(1, WED, "confirmed", { confirmedAt: kst("2026-12-30T16:45:00") });
		await toLatePool(1, WED, kst("2026-12-30T17:30:00"));
		expect(await strikes()).toEqual([]);
	});

	it("늦참 전환 기록은 결국 와서 합류하면 반영하지 않는다 — 불참·취소면 반영, 정시 복귀는 종료 때 보드에 남아야 면제", async () => {
		const at = kst("2027-01-03T18:30:00");
		for (const n of [1, 2, 3, 4, 5]) {
			await attend(n, WED);
			await toLatePool(n, WED, kst("2026-12-30T17:30:00"));
		}
		await cancel(3, WED, kst("2026-12-30T17:40:00"));
		// 4·5번은 정시로 되돌렸다(set_late_minutes 복귀). 시작 때 확정자 전원이 보드에 시드되므로 진행 중의
		//   '보드에 있음'은 왔다는 뜻이 아니다 — 종료 때 보드에 남아 있어야(운영진이 빼지 않아야) 왔다.
		for (const n of [4, 5]) {
			await login(n);
			await db.query(
				"update attendances set status = 'confirmed', confirmed_at = $2 where member_id = $1",
				[uid(n), kst("2026-12-30T17:45:00")],
			);
		}
		await setStatus(WED, "active");
		await board(WED, [4, 5]); // [경기 시작] — 확정자만 시드된다
		await board(WED, [1]); // 1번은 20:30 에 도착해 늦참으로 합류
		expect(await until(1, MON, at)).toBeNull();
		expect(await until(2, MON, at)).toBe(UNTIL); // 늦참으로 옮기고 오지 않았다
		expect(await until(3, MON, at)).toBe(UNTIL); // 늦참으로 옮긴 뒤 취소
		expect(await until(4, MON, at)).toBe(UNTIL); // 진행 중 — 시드된 보드 행은 아직 증거가 아니다
		expect(await until(5, MON, at)).toBe(UNTIL);
		// 5번은 오지 않아 운영진이 보드에서 뺐다
		await db.query("delete from session_players where member_id = $1", [uid(5)]);
		await setNow(kst("2026-12-30T22:00:00"));
		await setStatus(WED, "closed");
		expect(await until(1, MON, at)).toBeNull();
		expect(await until(2, MON, at)).toBe(UNTIL);
		expect(await until(4, MON, at)).toBeNull(); // 정시로 돌아와 끝까지 보드에 있었다 = 왔다
		expect(await until(5, MON, at)).toBe(UNTIL); // 정시로 돌아왔지만 오지 않았다
		expect((await myStatus(1, kst("2027-01-02T12:00:00"))).next).toBeNull();
		expect((await myStatus(4, kst("2027-01-02T12:00:00"))).next).toBeNull();
	});

	it("늦은 취소 뒤 다시 신청해 대기로 있다가 현장에서 보드에 합류하면 반영하지 않는다", async () => {
		const at = kst("2027-01-03T18:30:00");
		await attend(1, WED);
		await cancel(1, WED, kst("2026-12-30T17:30:00"));
		await login(1);
		await db.query("update attendances set status = 'waitlisted', cancelled_at = null where member_id = $1", [uid(1)]);
		expect(await until(1, MON, at)).toBe(UNTIL);
		await setStatus(WED, "active");
		await board(WED, [1]);
		expect(await until(1, MON, at)).toBeNull();
	});

	it("콕 체크 회차는 늦참 합류도 콕이 확인돼야 빠진다", async () => {
		await db.query("update sessions set cock_check_enabled = true where id = $1", [WED]);
		await attend(1, WED);
		await toLatePool(1, WED, kst("2026-12-30T17:30:00"));
		await board(WED, [1], { cockChecked: false });
		const at = kst("2027-01-03T18:30:00");
		expect(await until(1, MON, at)).toBe(UNTIL);
		await db.query("update session_players set cock_checked = true where member_id = $1", [uid(1)]);
		expect(await until(1, MON, at)).toBeNull();
	});

	it("운영진이 뺀 취소·호출자 없는 경로(cron/sync)는 제외", async () => {
		await attend(1, WED);
		await attend(2, WED);
		await cancel(1, WED, kst("2026-12-30T17:30:00"), ADMIN);
		await cancel(2, WED, kst("2026-12-30T17:30:00"), null);
		expect(await strikes()).toEqual([]);
	});

	it("게스트는 제외 — 초대된 행이든 게스트 회원 본인이든", async () => {
		await attend(GUEST, WED, "confirmed", { invitedBy: 1 });
		await cancel(GUEST, WED, kst("2026-12-30T17:30:00"), 1);
		await db.query("delete from attendances where member_id = $1", [uid(GUEST)]);
		await attend(GUEST, WED);
		await cancel(GUEST, WED, kst("2026-12-30T17:30:00"), GUEST);
		expect(await strikes()).toEqual([]);
	});

	it("대관비 장소 · 시각 없는 회차 · 시행일 전 취소는 제외, 시행일 당일부터 기록", async () => {
		await attend(1, WED_PAID);
		await attend(2, NOSCHED);
		await attend(3, PRE, "confirmed", { confirmedAt: kst("2026-12-17T12:00:00") });
		await attend(4, MON_FIRST, "confirmed", { confirmedAt: kst("2026-12-20T12:00:00") });
		await cancel(1, WED_PAID, kst("2026-12-30T17:30:00"));
		await cancel(2, NOSCHED, kst("2026-12-30T17:30:00"));
		await cancel(3, PRE, kst("2026-12-18T17:30:00"));
		await cancel(4, MON_FIRST, kst("2026-12-21T17:30:00"));
		expect((await strikes()).map((s) => s.session_id)).toEqual([MON_FIRST]);
	});

	it("취소 → 재신청 → 다시 늦은 취소해도 회차당 한 번(첫 기록 유지)", async () => {
		await attend(1, WED);
		await cancel(1, WED, kst("2026-12-30T17:10:00"));
		await db.query(
			"update attendances set status = 'confirmed', confirmed_at = $2 where member_id = $1",
			[uid(1), kst("2026-12-30T17:15:00")],
		);
		await cancel(1, WED, kst("2026-12-30T18:20:00"));
		expect((await strikes(1)).map((s) => s.event_at)).toEqual([
			kst("2026-12-30T17:10:00"),
		]);
	});

	it("기록이 실패해도 취소는 그대로 된다(예외 격리)", async () => {
		await db.exec(`create or replace function public.session_op_free(p_session_id bigint)
			returns boolean language plpgsql as $$ begin raise exception 'boom'; end $$`);
		await attend(1, WED);
		await cancel(1, WED, kst("2026-12-30T17:30:00"));
		expect(
			await scalar("select status from attendances where member_id = $1", [uid(1)]),
		).toBe("cancelled");
		expect(await strikes()).toEqual([]);
	});
});

describe("노쇼 기록(sessions → closed)", () => {
	it("보드가 있으면 확정인데 합류하지 않은 회원만 노쇼 — 대기·게스트·비활성은 제외", async () => {
		await attend(1, WED);
		await attend(2, WED);
		await attend(3, WED, "waitlisted");
		await attend(GUEST, WED, "confirmed", { invitedBy: 1 });
		await attend(INACTIVE, WED);
		await board(WED, [1]);
		await setNow(kst("2026-12-30T21:30:00"));
		await setStatus(WED, "closed");
		expect(await strikes()).toEqual([
			{
				member: uid(2),
				session_id: WED,
				kind: "no_show",
				// 노쇼는 '일어난' 시각 = 회차 시작으로 기록한다(종료 처리가 늦어도 같은 주기).
				event_at: kst("2026-12-30T18:00:00"),
				session_at: kst("2026-12-30T18:00:00"),
			},
		]);
	});

	it("콕 체크 회차는 보드에 있어도 콕이 확인돼야 합류다(대기 포인트 노쇼와 같은 술어)", async () => {
		await db.query("update sessions set cock_check_enabled = true where id = $1", [WED]);
		await attend(1, WED);
		await attend(2, WED);
		await board(WED, [1], { cockChecked: true });
		await board(WED, [2], { cockChecked: false });
		await setStatus(WED, "closed");
		expect((await strikes()).map((s) => s.member)).toEqual([uid(2)]);
	});

	it("보드 없는 회차(미진행) · 대관비 장소 · 시행일 전 회차는 노쇼를 따지지 않는다", async () => {
		await attend(1, WED); // 보드 없음
		await attend(2, WED_PAID);
		await attend(3, PRE);
		await board(WED_PAID, [ADMIN]);
		await board(PRE, [ADMIN]);
		await setStatus(WED, "closed");
		await setStatus(WED_PAID, "closed");
		await setStatus(PRE, "closed");
		expect(await strikes()).toEqual([]);
	});

	it("종료가 그 주기의 공개(일요일 18:00)를 넘겨 처리되면 다음 공개 한 번에 반영한다(조용히 사라지지 않게)", async () => {
		await attend(1, WED); // 12/30(수) 회차 → 원래 반영 공개 = 2027-01-03 18:00
		await attend(2, WED);
		await board(WED, [ADMIN]);
		await setNow(kst("2027-01-04T18:10:00")); // 다음 날 회차 [경기 시작]의 단일 active 정리 등
		await setStatus(WED, "closed");
		expect(await strikes(1)).toEqual([
			{
				member: uid(1),
				session_id: WED,
				kind: "no_show",
				event_at: R, // 지나간 창 대신 그다음 공개 주기로
				session_at: kst("2026-12-30T18:00:00"), // 사유 날짜는 회차 그대로
			},
		]);
		expect(await until(1, MON_AFTER, kst("2027-01-10T18:10:00"))).toBe(
			kst("2027-01-10T19:00:00"),
		);
		expect(await myStatus(1, kst("2027-01-05T12:00:00"))).toMatchObject({
			current: null,
			next: { reveal_at: kst("2027-01-10T18:00:00") },
		});
	});

	it("공개 전에 닫으면 노쇼는 회차 시작 시각 그대로(그 주기의 공개에 반영)", async () => {
		await attend(1, WED);
		await board(WED, [ADMIN]);
		await setNow(kst("2027-01-03T17:59:59"));
		await setStatus(WED, "closed");
		expect((await strikes(1)).map((s) => s.event_at)).toEqual([kst("2026-12-30T18:00:00")]);
		expect(await until(1, MON, kst("2027-01-03T18:10:00"))).toBe(UNTIL);
	});

	it("closed → open → closed 로 다시 닫혀도 한 번만 기록한다", async () => {
		await attend(1, WED);
		await board(WED, [ADMIN]);
		await setStatus(WED, "closed");
		await setStatus(WED, "open");
		await setStatus(WED, "closed");
		expect(await strikes()).toHaveLength(1);
	});

	it("기록이 실패해도 회차 종료는 그대로 된다(예외 격리)", async () => {
		await db.exec(`create or replace function public.wait_points_joined(p_session_id bigint, p_member uuid)
			returns boolean language plpgsql as $$ begin raise exception 'boom'; end $$`);
		await attend(1, WED);
		await board(WED, [ADMIN]);
		await setStatus(WED, "closed");
		expect(await scalar("select status from sessions where id = $1", [WED])).toBe(
			"closed",
		);
		expect(await strikes()).toEqual([]);
	});
});

describe("공개 시각 R", () => {
	it.each([
		["일요일 17:59:59 → 지난주 일요일", kst("2027-01-03T17:59:59"), kst("2026-12-27T18:00:00")],
		["일요일 18:00 정각 → 그날", kst("2027-01-03T18:00:00"), R],
		["일요일 18:59:59", kst("2027-01-03T18:59:59"), R],
		["일요일 19:00", kst("2027-01-03T19:00:00"), R],
		["일요일 23:30(UTC 로는 같은 날 14:30)", kst("2027-01-03T23:30:00"), R],
		["일요일 00:30(UTC 로는 토요일)", kst("2027-01-03T00:30:00"), kst("2026-12-27T18:00:00")],
		["토요일", kst("2027-01-02T23:00:00"), kst("2026-12-27T18:00:00")],
		["월요일 00:00", kst("2027-01-04T00:00:00"), R],
		["UTC 표기 입력(09:00Z = 18:00 KST)", "2027-01-03T09:00:00Z", R],
	])("%s", async (_label, at, expected) => {
		expect(
			await scalar("select open_delay_iso(open_delay_reveal_at($1::timestamptz))", [at]),
		).toBe(expected);
	});
});

describe("신청 지연 판정(open_delay_until)", () => {
	beforeEach(async () => {
		// 공개 R(2027-01-03 18:00) 주기 [2026-12-27 18:00, R) 안의 늦은 취소
		await seedStrike(1, WED, kst("2026-12-30T17:30:00"));
	});

	it("창 [R, R+60분): 17:59:59 · 19:00 은 null, 18:00 · 18:59:59 은 19:00 까지", async () => {
		expect(await until(1, MON, kst("2027-01-03T17:59:59"))).toBeNull();
		expect(await until(1, MON, kst("2027-01-03T18:00:00"))).toBe(UNTIL);
		expect(await until(1, MON, kst("2027-01-03T18:59:59"))).toBe(UNTIL);
		expect(await until(1, MON, kst("2027-01-03T19:00:00"))).toBeNull();
		// 기록 없는 회원은 창 안에서도 null
		expect(await until(2, MON, kst("2027-01-03T18:30:00"))).toBeNull();
	});

	it("대상 회차 = 정기 회차 · KST 날짜 (R일, R일+7] · 취소 아님 — 대관비 회차도 포함(페널티는 모든 회차)", async () => {
		const at = kst("2027-01-03T18:30:00");
		expect(await until(1, MON, at)).toBe(UNTIL);
		expect(await until(1, SUN_NEXT, at)).toBe(UNTIL);
		expect(await until(1, NOPLACE, at)).toBe(UNTIL);
		expect(await until(1, MON_PAID, at)).toBe(UNTIL);
		expect(await until(1, SUN_SAME, at)).toBeNull();
		expect(await until(1, MON_AFTER, at)).toBeNull();
		expect(await until(1, TUE_CANCELLED, at)).toBeNull();
		// 수동 추가 일회성은 만든 즉시 열려 며칠째 신청을 받던 회차다 — 공개 때 잠그지 않는다.
		expect(await until(1, ONEOFF, at)).toBeNull();
	});

	it("무효 기록: 면제 · 회차 취소 · 미진행 종료(보드 없음)는 반영하지 않고, 진행된 종료 회차는 반영한다", async () => {
		const at = kst("2027-01-03T18:30:00");
		await setStatus(WED, "cancelled");
		expect(await until(1, MON, at)).toBeNull();
		await setStatus(WED, "closed"); // 보드 없음 = 미진행
		expect(await until(1, MON, at)).toBeNull();
		await board(WED, [ADMIN]);
		expect(await until(1, MON, at)).toBe(UNTIL);
		await db.query("update open_delay_strikes set waived_at = now()");
		expect(await until(1, MON, at)).toBeNull();
	});

	it("주기 경계: R−7일 정각 기록은 이번 공개, 그 직전은 지난 공개, R 이후 기록은 다음 공개로", async () => {
		const at = kst("2027-01-03T18:30:00");
		await seedStrike(2, MON_FIRST, kst("2026-12-27T18:00:00"));
		await seedStrike(3, MON_FIRST, kst("2026-12-27T17:59:59"));
		await seedStrike(4, MON_FIRST, R);
		expect(await until(2, MON, at)).toBe(UNTIL);
		expect(await until(3, MON, at)).toBeNull();
		expect(await until(4, MON, at)).toBeNull();
		// R 에 생긴 기록은 다음 공개(R+7일) 창에서 막는다.
		expect(await until(4, MON_AFTER, kst("2027-01-10T18:10:00"))).toBe(
			kst("2027-01-10T19:00:00"),
		);
	});

	it("창 밖에서는 테이블을 하나도 읽지 않는다(시간 비교만으로 null)", async () => {
		await db.exec(`alter table open_delay_strikes rename to open_delay_strikes_hidden;
			alter table sessions rename to sessions_hidden;
			alter table places rename to places_hidden;`);
		for (const at of [
			kst("2027-01-03T17:59:59"),
			kst("2027-01-03T19:00:00"),
			kst("2027-01-05T12:00:00"),
		])
			expect(await until(1, MON, at)).toBeNull();
		// 창 안에서는 읽는다 — 위 결과가 우연이 아니라는 대조군.
		await setNow(kst("2027-01-03T18:30:00"));
		await expectError(
			"select open_delay_until($1, $2)",
			[uid(1), MON],
			'relation "public.open_delay_strikes" does not exist',
		);
	});
});

describe("join_session 가드", () => {
	beforeEach(async () => {
		await seedStrike(1, WED, kst("2026-12-30T17:30:00"));
	});

	it("창 안에서는 join_delayed(해제 시각 detail)로 막고, 카운터 잠금을 잡기 전에 거절한다", async () => {
		await setNow(kst("2027-01-03T18:30:00"));
		await login(1);
		const error = await expectError(
			"select join_session($1)",
			[MON],
			"join_delayed",
		);
		expect(error.detail).toBe(UNTIL);
		// 티켓을 들고 와도 막힌다(누르는 것 자체를 막는 규칙).
		await expectError("select join_session($1, true)", [MON], "join_delayed");
		expect(
			await scalar("select count(*)::int from session_counters where session_id = $1", [MON]),
		).toBe(0);
		expect(
			await scalar("select count(*)::int from attendances where session_id = $1", [MON]),
		).toBe(0);
	});

	it("같은 창에서도 기록 없는 회원은 정상 신청, 기록 있는 회원은 대관비 회차도 막힌다", async () => {
		await setNow(kst("2027-01-03T18:30:00"));
		await login(2);
		expect(await scalar("select status from join_session($1)", [MON])).toBe("confirmed");
		expect(await scalar("select status from join_session($1)", [MON_PAID])).toBe(
			"confirmed",
		);
		await login(1);
		const error = await expectError("select join_session($1)", [MON_PAID], "join_delayed");
		expect(error.detail).toBe(UNTIL);
		// 수동 추가 일회성도 이번 공개와 무관하니 그대로 받는다.
		expect(await scalar("select status from join_session($1)", [ONEOFF])).toBe(
			"confirmed",
		);
	});

	it("19:00 이 되면 같은 회원이 정상 신청한다", async () => {
		await setNow(kst("2027-01-03T19:00:00"));
		await login(1);
		expect(await scalar("select status from join_session($1)", [MON])).toBe("confirmed");
	});
});

describe("open_delay_my_status", () => {
	it("로그인하지 않으면 거절", async () => {
		await setNow(kst("2027-01-02T12:00:00"));
		await login(null);
		await expectError("select open_delay_my_status()", [], "not authenticated");
	});

	it("기록이 없으면 상수만 있고 current · next 는 null", async () => {
		expect(await myStatus(1, kst("2027-01-02T12:00:00"))).toEqual({
			delay_minutes: 60,
			cancel_lead_minutes: 60,
			effective_from: kst("2026-12-21T00:00:00"),
			current: null,
			next: null,
		});
	});

	it("공개 전(토요일): 실제 늦은 취소가 next 로 보인다", async () => {
		await attend(1, WED);
		await cancel(1, WED, kst("2026-12-30T17:30:00"));
		const strike = {
			kind: "late_cancel",
			session_id: WED,
			session_at: kst("2026-12-30T18:00:00"),
			event_at: kst("2026-12-30T17:30:00"),
		};
		expect(await myStatus(1, kst("2027-01-02T12:00:00"))).toMatchObject({
			current: null,
			next: { reveal_at: R, until: UNTIL, strikes: [strike] },
		});
	});

	it("창 안: current 에 지연 대상 회차와 사유가, 창이 지나면 둘 다 null", async () => {
		await attend(1, WED);
		await cancel(1, WED, kst("2026-12-30T17:30:00"));
		const status = await myStatus(1, kst("2027-01-03T18:30:00"));
		expect(status.current).toEqual({
			reveal_at: R,
			until: UNTIL,
			session_ids: [MON, MON_PAID, NOPLACE, SUN_NEXT], // 회차 시각순(같으면 id순), 범위 밖·취소·일회성 제외
			strikes: [
				{
					kind: "late_cancel",
					session_id: WED,
					session_at: kst("2026-12-30T18:00:00"),
					event_at: kst("2026-12-30T17:30:00"),
				},
			],
		});
		expect(status.next).toBeNull();
		expect(await myStatus(1, kst("2027-01-03T19:00:00"))).toMatchObject({
			current: null,
			next: null,
		});
	});

	it("창 안에 이번 공개분과 다음 공개분이 함께 있으면 둘 다 보인다", async () => {
		await seedStrike(1, WED, kst("2026-12-30T17:30:00"));
		await seedStrike(1, SUN_SAME, kst("2027-01-03T18:20:00"));
		const status = await myStatus(1, kst("2027-01-03T18:30:00"));
		expect(status.current).toMatchObject({ until: UNTIL });
		expect(status.next).toMatchObject({
			reveal_at: kst("2027-01-10T18:00:00"),
			until: kst("2027-01-10T19:00:00"),
			strikes: [{ session_id: SUN_SAME, event_at: kst("2027-01-03T18:20:00") }],
		});
	});

	// 두 쪽을 따로 만들었으므로 실제 RPC 출력을 클라 파서·미러에 그대로 통과시켜 본다 — 키 이름이나
	// 상수가 한쪽만 바뀌면 화면은 조용히 '안내 없음'으로 떨어지기 때문에(파서가 null 을 돌려준다) 여기서 잡는다.
	it("실제 출력이 클라 파서·상수 미러(src/lib/schedule/openDelay.ts)와 맞는다", async () => {
		await attend(1, WED);
		await cancel(1, WED, kst("2026-12-30T17:30:00"));

		const before = parseOpenDelayStatus(await myStatus(1, kst("2027-01-02T12:00:00")));
		expect(before).not.toBeNull();
		expect(before!.delayMinutes).toBe(OPEN_DELAY_MINUTES);
		expect(before!.cancelLeadMinutes).toBe(OPEN_DELAY_CANCEL_LEAD_MIN);
		expect(Date.parse(before!.effectiveFrom)).toBe(Date.parse(OPEN_DELAY_EFFECTIVE_FROM));
		const satMs = Date.parse(kst("2027-01-02T12:00:00"));
		expect(upcomingDelay(before, satMs)?.strikes).toEqual([
			{
				kind: "late_cancel",
				sessionId: WED,
				sessionAt: kst("2026-12-30T18:00:00"),
				eventAt: kst("2026-12-30T17:30:00"),
			},
		]);
		// 받아 둔 next 만으로도 공개 순간 화면이 서버와 같은 해제 시각을 낸다.
		expect(activeDelay(before, Date.parse(R))?.untilMs).toBe(Date.parse(UNTIL));

		const inWindowMs = Date.parse(kst("2027-01-03T18:30:00"));
		const during = parseOpenDelayStatus(await myStatus(1, kst("2027-01-03T18:30:00")));
		expect(revealAtMs(inWindowMs)).toBe(Date.parse(R));
		expect(activeDelay(during, inWindowMs)).toMatchObject({
			revealAtMs: Date.parse(R),
			untilMs: Date.parse(UNTIL),
			sessionIds: [MON, MON_PAID, NOPLACE, SUN_NEXT],
		});
	});
});

describe("open_delay_waive", () => {
	it("운영진만 면제할 수 있고, 면제하면 지연이 풀린다", async () => {
		const id = await seedStrike(1, WED, kst("2026-12-30T17:30:00"));
		await setNow(kst("2027-01-03T18:30:00"));
		await login(2);
		await expectError("select open_delay_waive($1, 'x')", [id], "forbidden");

		await login(ADMIN);
		await setAdmin(true);
		await expectError("select open_delay_waive($1)", [id + 999], "strike not found");
		await db.query("select open_delay_waive($1, '현장 확인 — 콕 미확인 오탐')", [id]);
		const row = (
			await db.query<{ waived_at: string; waived_by: string; waive_note: string }>(
				"select open_delay_iso(waived_at) as waived_at, waived_by::text as waived_by, waive_note from open_delay_strikes where id = $1",
				[id],
			)
		).rows[0];
		expect(row).toEqual({
			waived_at: kst("2027-01-03T18:30:00"),
			waived_by: uid(ADMIN),
			waive_note: "현장 확인 — 콕 미확인 오탐",
		});
		expect(await until(1, MON, kst("2027-01-03T18:30:00"))).toBeNull();
		expect((await myStatus(1, kst("2027-01-03T18:30:00"))).current).toBeNull();
	});
});

describe("open_delay_session_strikes (운영진 회차 목록)", () => {
	const list = async (session: number, at: string) => {
		await setNow(at);
		return scalar<Array<Record<string, unknown>>>(
			"select open_delay_session_strikes($1)",
			[session],
		);
	};
	const states = (rows: Array<Record<string, unknown>>) =>
		Object.fromEntries(rows.map((r) => [r.name, r.state]));

	beforeEach(async () => {
		await db.query(
			`update members set name = case id
				when $1 then '일번' when $2 then '이번' when $3 then '삼번' when $4 then '사번'
				when $5 then '운영' else name end`,
			[uid(1), uid(2), uid(3), uid(4), uid(ADMIN)],
		);
	});

	it("운영진만 부를 수 있고, 기록이 없으면 빈 배열", async () => {
		await seedStrike(1, WED, kst("2026-12-30T17:30:00"));
		await login(2);
		await expectError("select open_delay_session_strikes($1)", [WED], "forbidden");
		await login(ADMIN);
		await setAdmin(true);
		expect(await list(MON, kst("2027-01-01T12:00:00"))).toEqual([]);
	});

	it("반영 예정 · 합류해 자동 제외 · 면제를 가르고, 공개+60분이 지나면 반영됨으로 바뀐다", async () => {
		await seedStrike(1, WED, kst("2026-12-30T17:30:00"));
		// 늦참으로 옮긴 뒤 현장에서 보드에 합류 → 자동 제외
		await attend(2, WED, "late_pool", { confirmedAt: null });
		await seedStrike(2, WED, kst("2026-12-30T17:40:00"));
		await board(WED, [2]);
		const noShow = await seedStrike(3, WED, kst("2026-12-30T18:00:00"), "no_show");
		await login(ADMIN);
		await setAdmin(true);

		const before = await list(WED, kst("2027-01-01T12:00:00"));
		expect(states(before)).toEqual({ 일번: "pending", 이번: "joined", 삼번: "pending" });
		expect(before[0]).toMatchObject({
			name: "일번",
			kind: "late_cancel",
			event_at: kst("2026-12-30T17:30:00"),
			reveal_at: R,
			until: UNTIL,
			waived_at: null,
			waived_by: null,
		});
		// 실제 출력이 클라 파서(src/lib/schedule/openDelay.ts parseSessionStrikes)를 그대로 통과한다.
		expect(parseSessionStrikes(before)).toEqual([
			expect.objectContaining({ name: "일번", kind: "late_cancel", state: "pending", until: UNTIL }),
			expect.objectContaining({ name: "이번", kind: "late_cancel", state: "joined" }),
			expect.objectContaining({ name: "삼번", kind: "no_show", state: "pending", revealAt: R }),
		]);
		// 화면 목록과 실제 가드가 같은 판정이다: 반영 예정은 막히고, 자동 제외는 안 막힌다.
		expect(await until(1, MON, kst("2027-01-03T18:30:00"))).toBe(UNTIL);
		expect(await until(2, MON, kst("2027-01-03T18:30:00"))).toBeNull();

		await setNow(kst("2027-01-02T09:00:00"));
		await db.query("select open_delay_waive($1, '현장 확인')", [noShow]);
		const after = await list(WED, kst("2027-01-02T09:00:00"));
		expect(after.find((r) => r.name === "삼번")).toMatchObject({
			state: "waived",
			waived_at: kst("2027-01-02T09:00:00"),
			waived_by: "운영",
			waive_note: "현장 확인",
		});
		expect(await until(3, MON, kst("2027-01-03T18:30:00"))).toBeNull();

		// 창 안(18:59:59)은 아직 면제할 의미가 있다 → pending, 19:00 부터 applied
		expect(states(await list(WED, kst("2027-01-03T18:59:59"))).일번).toBe("pending");
		expect(states(await list(WED, kst("2027-01-03T19:00:00"))).일번).toBe("applied");
	});

	it("운영진 취소 회차 · 미진행 종료(보드 없음) 회차의 기록은 void", async () => {
		await seedStrike(1, TUE_CANCELLED, kst("2027-01-05T17:30:00"));
		await seedStrike(4, MON_FIRST, kst("2026-12-21T18:00:00"), "no_show");
		await setStatus(MON_FIRST, "closed");
		await login(ADMIN);
		await setAdmin(true);
		expect(states(await list(TUE_CANCELLED, kst("2027-01-06T12:00:00")))).toEqual({
			일번: "void",
		});
		expect(states(await list(MON_FIRST, kst("2026-12-22T12:00:00")))).toEqual({
			사번: "void",
		});
	});
});
