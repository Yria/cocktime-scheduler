import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	dayNum,
	type GrassCell,
	type GrassWeek,
} from "../../lib/stats/playRecord";

/** 첫 칸은 달 라벨 줄(빈칸), 그 아래 월…일 */
const ROW_LABELS = ["", "월", "", "수", "", "금", "", "일"];
const LEGEND: GrassCell["level"][] = [0, 1, 2, 3, 4];

/** 'YYYY-MM-DD' → '11월 30일 (월)'. 문자열에서 바로 만든다(기기 시간대 영향 없음). */
function dayLabel(ymd: string): string {
	const [, m, d] = ymd.split("-").map(Number);
	const dow = "일월화수목금토"[new Date(dayNum(ymd) * 86_400_000).getUTCDay()];
	return `${m}월 ${d}일 (${dow})`;
}

const cellText = (c: GrassCell) =>
	`${dayLabel(c.date)} · ${c.games > 0 ? `${c.games}경기` : "참여 안 함"}`;

interface Props {
	weeks: GrassWeek[];
}

/**
 * 참여 잔디 — 깃헙 기여 그래프 모양. 열 = 주(월요일 시작), 행 = 월…일, 진하기 = 그날 경기 수.
 * - 색은 초록 한 가지 명도 단계(0은 트랙색). 색만으로 말하지 않도록 칸마다 aria-label 과,
 *   누르거나 올려 둔 칸을 글로 읽어 주는 캡션 줄을 둔다(title 은 터치에서 안 뜬다).
 * - 52주는 390px 에 안 들어가므로 잔디만 가로 스크롤한다(세로 고정 높이 스크롤은 만들지 않는다).
 *   처음엔 오른쪽 끝(이번 주)이 보이게 맞춘다.
 */
export default function ContributionGrass({ weeks }: Props) {
	const scroller = useRef<HTMLDivElement>(null);
	// 날짜만 기억하고 칸은 매 렌더 새 weeks 에서 찾는다 — 새로고침 뒤 캡션이 옛 경기 수를 보여주지 않게.
	const [pickedDate, setPickedDate] = useState<string | null>(null);

	// 데이터가 바뀔 때마다(첫 렌더·새로고침) 최신 주로 붙인다.
	useLayoutEffect(() => {
		const el = scroller.current;
		if (el) el.scrollLeft = el.scrollWidth;
	}, [weeks]);

	const byDate = useMemo(() => {
		const m = new Map<string, GrassCell>();
		for (const w of weeks) for (const c of w.cells) m.set(c.date, c);
		return m;
	}, [weeks]);
	const picked = pickedDate ? (byDate.get(pickedDate) ?? null) : null;

	// 칸이 수백 개라 핸들러는 그리드 하나에 단다(이벤트 위임).
	const pick = (target: EventTarget) => {
		const date = (target as HTMLElement).closest<HTMLElement>("[data-date]")
			?.dataset.date;
		const c = date ? byDate.get(date) : undefined;
		if (c && !c.future) setPickedDate(c.date);
	};

	return (
		<div className="me-grass">
			<div className="me-grass-body">
				<div className="me-grass-rows" aria-hidden="true">
					{ROW_LABELS.map((l, i) => (
						<span key={i}>{l}</span>
					))}
				</div>
				<div className="me-grass-scroll" ref={scroller}>
					<div
						className="me-grass-grid"
						role="group"
						aria-label={`최근 ${weeks.length}주 참여 잔디`}
						onClick={(e) => pick(e.target)}
						onPointerOver={(e) => {
							if (e.pointerType === "mouse") pick(e.target);
						}}
					>
						{weeks.map((w) => (
							<div key={w.start} className="me-grass-col">
								<span className="me-grass-month" aria-hidden="true">
									{w.monthLabel ?? ""}
								</span>
								{w.cells.map((c) =>
									c.future ? (
										<i key={c.date} className="me-grass-cell" data-future="" />
									) : (
										<i
											key={c.date}
											className="me-grass-cell"
											data-date={c.date}
											data-level={c.level}
											data-picked={picked?.date === c.date ? "" : undefined}
											// 참여 안 한 날까지 하나하나 읽히면 스크린리더가 수백 칸을 넘겨야 한다 — 참여한 날만 읽힌다.
											role={c.level > 0 ? "img" : undefined}
											aria-label={c.level > 0 ? cellText(c) : undefined}
											aria-hidden={c.level > 0 ? undefined : true}
											title={cellText(c)}
										/>
									),
								)}
							</div>
						))}
					</div>
				</div>
			</div>
			<div className="me-grass-foot">
				<p className="me-grass-caption" aria-live="polite">
					{picked ? cellText(picked) : "칸을 누르면 그날 경기 수가 보여요"}
				</p>
				<div
					className="me-grass-legend"
					role="img"
					aria-label="적음에서 많음까지 5단계: 0, 1–2, 3–4, 5–6, 7경기 이상"
				>
					<span aria-hidden="true">적음</span>
					{LEGEND.map((l) => (
						<i
							key={l}
							className="me-grass-cell"
							data-level={l}
							aria-hidden="true"
						/>
					))}
					<span aria-hidden="true">많음</span>
				</div>
			</div>
		</div>
	);
}
