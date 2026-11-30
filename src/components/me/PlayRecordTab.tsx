import { useId, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
	buildGrass,
	dateRange,
	daysAgoLabel,
	kstToday,
	monthName,
	type PlayHighlights,
	type PlaySummary,
	shortDate,
	summarizeHighlights,
	summarizePlayRecord,
	weekdayOf,
} from "../../lib/stats/playRecord";
import {
	playRecordActions,
	usePlayRecordStore,
} from "../../store/playRecordStore";
import ContributionGrass, { GrassLegend } from "./ContributionGrass";

const num = (n: number) => n.toLocaleString("ko-KR");

/**
 * 기록 탭(승패 기록이 닫혀 있을 때) — 개인 경기 기록. 얼마나 나왔는지 · 잔디 · 연속 기록 · 숫자 몇 줄.
 * 승패·등급·파트너·게임 종류(혼/남/여복)는 넣지 않는다(2026-11-30 결정).
 *
 * - 요약 문장은 '지금까지'가 아니라 첫 기록일부터라고 말한다. 2026-06-29 전 경기는 회원과 이어져 있지
 *   않아(clubFirstDay) 창립 회원에게 '지금까지'는 거짓이 된다.
 * - 잔디는 요약 바로 아래 — 문장(얼마나)의 근거로 붙여 읽히게 하고, 높이가 바뀌는 연속 카드에 밀리지 않게.
 *
 * 연속 기록의 틀(2026-11-30 실측: 현재 '날' 연속은 회원 80%가 0, 나머지가 1):
 * - 단위마다 이름을 따로 쓴다. 주 단위 = '매주 참여', 날 단위 = '연속 참여'(한 이름에 두 단위를 섞지 않는다).
 * - 큰 숫자는 '매주 참여' 하나다. 이어지고 있으면(2주 이상) 'N주 연속', 아니면 '최장 N주 연속' 기록을 보인다.
 *   기록은 줄지 않으므로 쉬는 회원에게 0이나 '새로 세요' 같은 실패 화면을 보이지 않는다.
 *   두 주 연속으로 나온 적이 아직 없으면 큰 숫자 없이 기록 줄(최장 1일 · 최장 1주)만 조용히 둔다.
 * - 지난주까지 이어 온 줄이면 '이번 주에도 나오면 N주 연속이에요'를 한 줄 더한다(이번 주에 이미 나왔으면 없음).
 *   끊긴 회원에게는 붙이지 않는다('다시 1주째' 같은 말은 기운을 뺀다).
 * - '며칠 연속'은 최장 연속 참여(날짜 범위 포함)로 늘 보이고, 지금 2일 이상 이어가는 중일 때만 그 표시를 더한다.
 *
 * 불러오기는 MyPage 가 진입·새로고침 때 한다(폴링 없음). my_play_record 가 아직 배포 전이면
 * 오류 안내 + 다시 불러오기로 조용히 실패한다.
 */
export default function PlayRecordTab() {
	const data = usePlayRecordStore((s) => s.data);
	const loading = usePlayRecordStore((s) => s.loading);
	const loaded = usePlayRecordStore((s) => s.loaded);
	const error = usePlayRecordStore((s) => s.error);
	const navigate = useNavigate();
	const emptyTitleId = useId();

	const today = kstToday();
	const summary = useMemo(
		() => (data ? summarizePlayRecord(data.days, today) : null),
		[data, today],
	);
	const hi = useMemo(
		() => (data ? summarizeHighlights(data.days, today) : null),
		[data, today],
	);
	const weeks = useMemo(
		() => (data ? buildGrass(data.days, today, data.clubFirstDay) : []),
		[data, today],
	);

	if (!data && (loading || !loaded)) return <RecordSkeleton />;

	if (!data || !summary || !hi) {
		return (
			<div className="mr-play">
				<div className="mr-card mr-state" role="alert">
					<p className="mr-state-title">기록을 불러오지 못했어요</p>
					{error ? (
						<p className="mr-state-body">잠시 후 다시 시도해 주세요.</p>
					) : null}
					<button
						type="button"
						className="btn-lq-secondary"
						disabled={loading}
						onClick={() => void playRecordActions.load()}
					>
						다시 불러오기
					</button>
				</div>
			</div>
		);
	}

	if (summary.totalDays === 0) {
		return (
			<div className="mr-play">
				<section
					className="mr-card mr-state mr-state-empty"
					aria-labelledby={emptyTitleId}
				>
					<ContributionGrass weeks={weeks} today={today} ghost />
					<h2 id={emptyTitleId} className="mr-state-title">
						아직 참여 기록이 없어요
					</h2>
					<p className="mr-state-body">
						경기를 마친 날마다 잔디가 한 칸씩 채워져요.
					</p>
					{/* 참가 신청은 홈의 일정 목록에서 한다(/schedule 은 운영진 전용이라 회원은 홈으로 돌아간다) */}
					<button
						type="button"
						className="btn-lq-secondary"
						onClick={() => navigate("/")}
					>
						일정 보기
					</button>
				</section>
			</div>
		);
	}

	return (
		<div className="mr-play">
			<Summary s={summary} today={today} />
			<GrassCard weeks={weeks} today={today} hi={hi} />
			<StreakCard hi={hi} today={today} />
			<FactsCard s={summary} hi={hi} today={today} />
		</div>
	);
}

/** 첫 기록일부터 — 한 문장 요약(숫자는 크게, 말은 작게) + 하루 평균 */
function Summary({ s, today }: { s: PlaySummary; today: string }) {
	return (
		<section className="mr-summary">
			<h2 className="mr-headline">
				{s.firstDay && (
					<span className="mr-headline-lead">
						{shortDate(s.firstDay, today)}부터
					</span>
				)}
				<span className="mr-headline-line">
					<b className="mr-num-xl">{num(s.totalDays)}</b>일 나와서
				</span>
				<span className="mr-headline-line">
					<b className="mr-num-xl">{num(s.totalGames)}</b>경기를 뛰었어요
				</span>
			</h2>
			<p className="mr-summary-sub">
				하루 평균 {s.avgGamesPerDay.toFixed(1)}경기
			</p>
		</section>
	);
}

/** 연속 기록 — 큰 숫자는 '매주 참여' 하나, 아래 줄에 '연속 참여'(날) 기록 */
function StreakCard({ hi, today }: { hi: PlayHighlights; today: string }) {
	const titleId = useId();
	const cw = hi.currentWeekRun;
	const bw = hi.bestWeekRun;
	const cd = hi.currentDayRun;
	const bd = hi.bestDayRun;
	if (!bw || !bd) return null;

	const live = cw && cw.length >= 2 ? cw : null;
	// 두 주 연속으로 나온 적이 없으면 큰 숫자 없이 기록 줄만 보인다('최장 1주'를 크게 쓰지 않는다).
	const figure = live != null || bw.length >= 2;
	// 지난주까지 이어 온 줄 — 이번 주가 끝나기 전에 한 번 더 나오면 한 주가 늘어난다.
	const next = live && !hi.thisWeekPlayed ? live.length + 1 : null;
	// 지금 이어지는 날 연속(2일 이상)이 최장 기록과 같은 줄이면 최장 줄에 '진행 중'을 붙인다.
	const liveDays = cd && cd.length >= 2 ? cd : null;
	const bestDaysIsLive = liveDays != null && liveDays.end === bd.end;

	return (
		<section className="mr-card" aria-labelledby={titleId}>
			<h2 id={titleId} className="mr-card-title">
				연속 기록
			</h2>
			{figure && (
				<div className="mr-streak">
					<p className="mr-streak-caption">매주 참여</p>
					{live ? (
						<>
							<p className="mr-streak-figure">
								<b className="mr-num-lg">{num(live.length)}</b>주 연속
							</p>
							<p className="mr-streak-note">
								{shortDate(live.start, today)}부터 매주 나왔어요
							</p>
							{next && (
								<p className="mr-streak-next">
									이번 주에도 나오면 {num(next)}주 연속이에요
								</p>
							)}
						</>
					) : (
						<>
							<p className="mr-streak-figure">
								<span className="mr-streak-prefix">최장</span>
								<b className="mr-num-lg">{num(bw.length)}</b>주 연속
							</p>
							<p className="mr-streak-note">
								{shortDate(bw.start, today)}부터 {shortDate(bw.end, today)}까지
								매주 나왔어요
							</p>
						</>
					)}
				</div>
			)}

			<dl className={figure ? "mr-rows mr-rows-ruled" : "mr-rows"}>
				<div className="mr-row">
					<dt>최장 연속 참여</dt>
					<dd>
						<span className="mr-row-value">
							{bestDaysIsLive && <span className="mr-live">진행 중</span>}
							{num(bd.length)}일
						</span>
						{bd.length >= 2 && (
							<span className="mr-row-sub">
								{dateRange(bd.start, bd.end, today)}
							</span>
						)}
					</dd>
				</div>
				{liveDays && !bestDaysIsLive && (
					<div className="mr-row">
						<dt>지금 연속 참여</dt>
						<dd>
							<span className="mr-row-value">
								<span className="mr-live">진행 중</span>
								{num(liveDays.length)}일
							</span>
						</dd>
					</div>
				)}
				{((live && bw.length > live.length) || !figure) && (
					<div className="mr-row">
						<dt>최장 매주 참여</dt>
						<dd>
							<span className="mr-row-value">{num(bw.length)}주</span>
							{bw.length >= 2 && (
								<span className="mr-row-sub">
									{dateRange(bw.start, bw.end, today)}
								</span>
							)}
						</dd>
					</div>
				)}
			</dl>
		</section>
	);
}

/** 참여 잔디 + 월별 합계 표(스크린리더용 — 칸 대신 읽힌다) */
function GrassCard({
	weeks,
	today,
	hi,
}: {
	weeks: ReturnType<typeof buildGrass>;
	today: string;
	hi: PlayHighlights;
}) {
	const titleId = useId();
	return (
		<section className="mr-card mr-grass-card" aria-labelledby={titleId}>
			<div className="mr-card-head">
				<h2 id={titleId} className="mr-card-title">
					참여 잔디
				</h2>
				<GrassLegend />
			</div>
			<ContributionGrass weeks={weeks} today={today} />
			<table className="sr-only">
				<caption>월별 참여</caption>
				<thead>
					<tr>
						<th scope="col">달</th>
						<th scope="col">참여한 날</th>
						<th scope="col">경기</th>
					</tr>
				</thead>
				<tbody>
					{hi.months.map((m) => (
						<tr key={m.month}>
							<th scope="row">{monthName(m.month, today)}</th>
							<td>{m.days}일</td>
							<td>{m.games}경기</td>
						</tr>
					))}
				</tbody>
			</table>
		</section>
	);
}

/** 숫자 몇 줄 — 이번 달(지난달 곁들임) · 최근 참여 · 가장 많이 뛴 날 · 가장 많이 나온 달 */
function FactsCard({
	s,
	hi,
	today,
}: {
	s: PlaySummary;
	hi: PlayHighlights;
	today: string;
}) {
	const titleId = useId();
	const tm = hi.thisMonth;
	const lm = hi.lastMonth;
	const best = hi.bestMonth;
	// 나온 달이 둘 이상일 때만 '가장 많이 나온 달'이 뜻이 있다. 이번 달이 최다면 이번 달 줄에 표시한다.
	const manyMonths = hi.months.length >= 2;
	const thisIsBest = manyMonths && best?.month === tm.month && tm.days > 0;
	return (
		<section className="mr-card" aria-labelledby={titleId}>
			<h2 id={titleId} className="mr-card-title">
				한눈에 보기
			</h2>
			<dl className="mr-rows">
				<div className="mr-row">
					<dt>이번 달</dt>
					<dd>
						<span className="mr-row-value">
							{thisIsBest && <span className="mr-live">최다</span>}
							{tm.days > 0
								? `${num(tm.days)}일 · ${num(tm.games)}경기`
								: "아직 없어요"}
						</span>
						{lm.days > 0 && (
							<span className="mr-row-sub">
								지난달 {num(lm.days)}일 · {num(lm.games)}경기
							</span>
						)}
					</dd>
				</div>
				{s.lastDay && hi.daysSinceLast != null && (
					<div className="mr-row">
						<dt>최근 참여</dt>
						<dd>
							<span className="mr-row-value">
								{daysAgoLabel(hi.daysSinceLast)}
							</span>
							<span className="mr-row-sub">
								{shortDate(s.lastDay, today)} {weekdayOf(s.lastDay)}요일
							</span>
						</dd>
					</div>
				)}
				{hi.bestDay && (
					<div className="mr-row">
						<dt>가장 많이 뛴 날</dt>
						<dd>
							<span className="mr-row-value">{num(hi.bestDay.games)}경기</span>
							<span className="mr-row-sub">
								{shortDate(hi.bestDay.date, today)} {weekdayOf(hi.bestDay.date)}
								요일
							</span>
						</dd>
					</div>
				)}
				{manyMonths && best && !thisIsBest && (
					<div className="mr-row">
						<dt>가장 많이 나온 달</dt>
						<dd>
							<span className="mr-row-value">
								{monthName(best.month, today)}
							</span>
							<span className="mr-row-sub">
								{num(best.days)}일 · {num(best.games)}경기
							</span>
						</dd>
					</div>
				)}
			</dl>
		</section>
	);
}

/** 불러오는 중 — 화면 골격을 먼저 보인다(레이아웃이 뛰지 않게). 순서 = 요약 · 잔디 · 연속 기록 */
function RecordSkeleton() {
	return (
		<div className="mr-play" aria-busy="true">
			<p className="sr-only" role="status">
				기록을 불러오는 중이에요
			</p>
			<div className="mr-skel-summary" aria-hidden="true">
				<i style={{ width: 64 }} />
				<i style={{ width: "58%", height: 36 }} />
				<i style={{ width: "72%", height: 36 }} />
			</div>
			<div className="mr-card mr-skel-card mr-skel-tall" aria-hidden="true">
				<i style={{ width: 72 }} />
			</div>
			<div className="mr-card mr-skel-card" aria-hidden="true">
				<i style={{ width: 72 }} />
				<i style={{ width: "40%", height: 30 }} />
				<i style={{ width: "64%" }} />
			</div>
		</div>
	);
}
