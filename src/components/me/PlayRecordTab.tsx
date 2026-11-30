import { useMemo } from "react";
import {
	buildGrass,
	fullDate,
	kstToday,
	summarizePlayRecord,
} from "../../lib/stats/playRecord";
import {
	playRecordActions,
	usePlayRecordStore,
} from "../../store/playRecordStore";
import EmptyState from "../shared/EmptyState";
import ContributionGrass from "./ContributionGrass";

/**
 * 기록 탭(승패 기록이 닫혀 있을 때) — 개인 경기 기록. 얼마나 나왔는지 · 며칠/몇 주 연속인지 · 잔디.
 * 승패·등급·파트너·게임 종류(혼/남/여복)는 넣지 않는다(2026-11-30 결정).
 * 불러오기는 MyPage 가 진입·새로고침 때 한다(폴링 없음). my_play_record 가 아직 배포 전이면
 * 오류 안내 + 다시 불러오기로 조용히 실패한다.
 */
export default function PlayRecordTab() {
	const data = usePlayRecordStore((s) => s.data);
	const loading = usePlayRecordStore((s) => s.loading);
	const loaded = usePlayRecordStore((s) => s.loaded);
	const error = usePlayRecordStore((s) => s.error);

	const today = kstToday();
	const summary = useMemo(
		() => (data ? summarizePlayRecord(data.days, today) : null),
		[data, today],
	);
	const weeks = useMemo(
		() => (data ? buildGrass(data.days, today, data.clubFirstDay) : []),
		[data, today],
	);

	if (!data && (loading || !loaded))
		return <EmptyState loading style={{ padding: "40px 0" }} />;

	if (!data || !summary) {
		return (
			<div className="me-notice" role="alert">
				<strong>기록을 불러오지 못했어요</strong>
				{error ? "잠시 후 다시 시도해 주세요." : null}
				<div style={{ marginTop: 12 }}>
					<button
						type="button"
						className="btn-lq-secondary"
						style={{ padding: "8px 18px" }}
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
			<div className="me-notice">
				<strong>아직 참여 기록이 없어요</strong>
				모임에 나와 경기를 마치면 여기에 하루씩 쌓여요.
			</div>
		);
	}

	const s = summary;
	return (
		<div className="me-play">
			<div className="me-stats" aria-label="참여 요약">
				<div>
					<strong>{s.totalDays.toLocaleString("ko-KR")}일</strong>
					<span>참여</span>
				</div>
				<div>
					<strong>{s.totalGames.toLocaleString("ko-KR")}판</strong>
					<span>경기</span>
				</div>
				<div>
					<strong>{s.avgGamesPerDay.toFixed(1)}판</strong>
					<span>하루 평균</span>
				</div>
			</div>

			<section className="me-streak" aria-label="연속 참여">
				<div className="me-streak-main">
					<p className="me-streak-label text-muted">연속 참여</p>
					{s.currentDayStreak > 0 ? (
						<p className="me-streak-value text-strong">
							<b>{s.currentDayStreak}</b>일째
						</p>
					) : (
						// 날 단위 연속은 쉬는 날이 하루만 있어도 끊긴다 — 0을 크게 보이지 않고 다음 참여를 말한다.
						<p className="me-streak-value me-streak-idle text-muted">
							다음 참여부터 새로 세요
						</p>
					)}
					<p className="me-streak-sub text-faint">최장 {s.bestDayStreak}일</p>
				</div>
				<div className="me-streak-side">
					<p className="me-streak-label text-muted">매주 참여</p>
					<p className="me-streak-week text-strong">
						{s.currentWeekStreak > 0
							? `${s.currentWeekStreak}주 연속`
							: "새로 세는 중"}
					</p>
					<p className="me-streak-sub text-faint">최장 {s.bestWeekStreak}주</p>
				</div>
			</section>

			<p className="me-month">
				<span className="text-muted">이번 달</span>
				<strong className="text-strong">
					{s.thisMonthDays}일 · {s.thisMonthGames}판
				</strong>
			</p>

			<section className="me-grass-card" aria-label="참여 잔디">
				<h3 className="me-grass-title text-strong">참여 잔디</h3>
				<ContributionGrass weeks={weeks} />
			</section>

			{s.firstDay && (
				<p className="me-play-first text-faint">
					첫 참여 {fullDate(s.firstDay)}
					{s.lastDay && s.lastDay !== s.firstDay
						? ` · 최근 참여 ${fullDate(s.lastDay)}`
						: ""}
				</p>
			)}
		</div>
	);
}
