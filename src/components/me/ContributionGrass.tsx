import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	dayNum,
	type GrassCell,
	type GrassWeek,
	shortDate,
	weekdayOf,
	ymdOf,
} from "../../lib/stats/playRecord";

/** 칸 사이 간격(px) */
const GAP = 3;
/** 열 간격 후보 — 칸 13px·12px. 트랙 폭에 '정수 개의 주'가 딱 맞게(남는 폭이 가장 적게) 고른다 */
const PITCHES = [16, 15] as const;
/** 스크롤러 안쪽 여백 = GAP. 가장자리에 보이는 건 열 사이 빈 간격뿐이라 반쪽 칸이 생기지 않는다 */
const PAD = GAP;
/** 요일 라벨 — 월요일 시작, 한 줄 걸러 */
const ROW_LABELS = ["월", "", "수", "", "금", "", "일"];
const LEGEND: GrassCell["level"][] = [0, 1, 2, 3, 4];

interface Fit {
	pitch: number;
	cols: number;
}

/** 트랙 폭에 들어가는 열 수와 간격 — 남는 폭이 가장 적은 후보(같으면 큰 칸) */
function fitColumns(width: number, total: number): Fit {
	let best: (Fit & { waste: number }) | null = null;
	for (const pitch of PITCHES) {
		const cols = Math.max(
			1,
			Math.min(total, Math.floor((width - 2 * PAD + GAP) / pitch)),
		);
		const waste = width - (cols * pitch - GAP + 2 * PAD);
		if (!best || waste < best.waste) best = { pitch, cols, waste };
	}
	return best ?? { pitch: PITCHES[0], cols: Math.max(1, total) };
}

const fullDay = (date: string, today: string) =>
	`${shortDate(date, today)} ${weekdayOf(date)}요일`;

const gamesText = (c: GrassCell) =>
	c.games > 0 ? `${c.games}경기` : "기록 없음";

interface Props {
	weeks: GrassWeek[];
	today: string;
	/** 빈 상태 미리보기 — 칸을 고를 수 없고 스크린리더에서 숨긴다 */
	ghost?: boolean;
}

/**
 * 참여 잔디 — 깃헙 기여 그래프 모양. 열 = 주(월요일 시작), 행 = 월…일, 진하기 = 그날 경기 수.
 *
 * - 폭: 트랙(부모) 폭을 재서 '정수 개의 주'가 스크롤러를 딱 채우게 칸 간격을 고른다. 스크롤은 열 단위로
 *   스냅하고 안쪽 여백을 열 간격과 같게 둬, 어느 위치에 멈춰도 양 끝에 반쪽 칸이 보이지 않는다.
 *   처음엔 오른쪽 끝(이번 주)에 붙인다. 세로 고정 높이 스크롤은 만들지 않는다(가로 스크롤 하나뿐).
 *   넘겨 볼 주가 남은 쪽 가장자리는 흐리게 한다(스크롤 위치로만 — 보이는 열 수를 글로 쓰지 않는다).
 * - 오늘 칸은 테두리로 표시한다(빈 상태 미리보기에서는 '첫 칸이 생길 자리').
 * - 달 라벨은 스크롤 영역 안에서 온전히 보일 때만 그린다(가장자리에서 '월'만 삐져나오지 않게).
 * - 칸을 누르거나(마우스는 올리면) 그날 경기 수를 말풍선으로 보여준다. 말풍선은 스크롤러 밖(카드 기준)에
 *   두고 카드 안으로 위치를 맞춰 잘리지 않는다. 다시 누르거나 바깥을 누르면 닫힌다.
 * - 접근성: 칸은 전부 aria-hidden(빈 날 수백 칸을 읽지 않게). 잔디 전체가 하나의 탭 정지점이고
 *   방향키로 날짜를 옮기면 라이브 영역이 '11월 29일 일요일, 7경기'처럼 읽는다. 월별 합계 표는 호출부가 둔다.
 */
export default function ContributionGrass({
	weeks,
	today,
	ghost = false,
}: Props) {
	const trackRef = useRef<HTMLDivElement>(null);
	const scrollerRef = useRef<HTMLDivElement>(null);
	const colsRef = useRef<HTMLDivElement>(null);
	const bubbleRef = useRef<HTMLDivElement>(null);
	const frame = useRef(0);
	/** 마지막으로 누른 포인터 종류 — click 이 PointerEvent 가 아닌 브라우저(사파리)에서도 마우스/터치를 가른다 */
	const pointerKind = useRef("");
	const hintId = useId();
	const [width, setWidth] = useState(0);
	// 날짜만 기억하고 칸은 매 렌더 새 weeks 에서 찾는다 — 새로고침 뒤 옛 경기 수를 보이지 않게.
	const [picked, setPicked] = useState<string | null>(null);

	const fit = useMemo(
		() => (width > 0 ? fitColumns(width, weeks.length) : null),
		[width, weeks.length],
	);
	const pitch = fit?.pitch ?? PITCHES[0];

	const byDate = useMemo(() => {
		const m = new Map<string, { cell: GrassCell; col: number; row: number }>();
		weeks.forEach((w, col) =>
			w.cells.forEach((cell, row) => m.set(cell.date, { cell, col, row })),
		);
		return m;
	}, [weeks]);
	const pickedCell = picked ? (byDate.get(picked)?.cell ?? null) : null;
	const firstDate = weeks[0]?.cells[0]?.date ?? today;

	const months = useMemo(
		() =>
			weeks.flatMap((w, col) =>
				w.monthLabel ? [{ col, text: w.monthLabel }] : [],
			),
		[weeks],
	);

	// 트랙 폭 — 폭이 바뀔 때만 다시 맞춘다(높이 변화·스크롤에는 반응하지 않음).
	useLayoutEffect(() => {
		const el = trackRef.current;
		if (!el) return;
		setWidth(Math.floor(el.clientWidth));
		const ro = new ResizeObserver(([entry]) => {
			const w = Math.floor(entry.contentRect.width);
			setWidth((prev) => (prev === w ? prev : w));
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	/** 온전히 보이는 달 라벨만 남기고, 넘겨 볼 주가 남은 쪽 가장자리를 흐리게 표시한다 */
	const syncLabels = useCallback(() => {
		const sc = scrollerRef.current;
		if (!sc || !fit) return;
		const left = sc.scrollLeft;
		// 고정 문구('최근 N주')는 보이는 열 수와 어긋나기 쉽다 — 실제 스크롤 위치로만 신호를 낸다.
		// 빈 상태 미리보기는 넘겨 볼 게 없으니 흐리지 않는다.
		const moreLeft = !ghost && left > 1;
		const moreRight = !ghost && left + sc.clientWidth < sc.scrollWidth - 1;
		sc.toggleAttribute("data-more-left", moreLeft);
		sc.toggleAttribute("data-more-right", moreRight);
		const right = left + fit.cols * fit.pitch - GAP;
		const end = weeks.length * fit.pitch - GAP;
		// 흐린 가장자리 열(CSS 흐림 폭 = 열 간격 하나)에 걸친 라벨은 반쯤 지워져 다른 글자로 읽힌다
		// ('8월'이 '3월'처럼) — 그 열의 라벨은 감춘다.
		const fade = fit.pitch - PAD;
		const lo = left + (moreLeft ? fade : 0);
		const hi = Math.min(right, end) - (moreRight ? fade : 0);
		for (const el of sc.querySelectorAll<HTMLElement>("[data-month-col]")) {
			const x = Number(el.dataset.monthCol) * fit.pitch;
			const w = el.offsetWidth;
			const shown = x >= lo - 0.5 && x + w <= hi + 0.5;
			el.toggleAttribute("data-off", !shown);
		}
	}, [fit, weeks.length, ghost]);

	/** 말풍선을 고른 칸 위(자리가 없으면 아래)에, 카드 안으로 맞춰 놓는다 */
	const placeBubble = useCallback(() => {
		const bub = bubbleRef.current;
		const sc = scrollerRef.current;
		if (!bub || !sc || !picked) return;
		const cell = sc.querySelector<HTMLElement>(`[data-date="${picked}"]`);
		const box = bub.offsetParent as HTMLElement | null;
		if (!cell || !box) return;
		const rb = box.getBoundingClientRect();
		const rc = cell.getBoundingClientRect();
		const rs = sc.getBoundingClientRect();
		// 스크롤해서 칸이 보이는 영역 밖으로 나가면 숨긴다(고른 날은 기억)
		if (rc.left < rs.left + PAD - 1 || rc.right > rs.right - PAD + 1) {
			bub.dataset.hidden = "";
			return;
		}
		delete bub.dataset.hidden;
		const edge = 8;
		const bw = bub.offsetWidth;
		const bh = bub.offsetHeight;
		const cx = rc.left + rc.width / 2 - rb.left;
		const left = Math.min(Math.max(cx - bw / 2, edge), rb.width - bw - edge);
		let top = rc.top - rb.top - bh - 9;
		const below = top < edge;
		if (below) top = rc.bottom - rb.top + 9;
		bub.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
		bub.style.setProperty("--caret", `${Math.round(cx - left)}px`);
		bub.toggleAttribute("data-below", below);
	}, [picked]);

	const onScroll = () => {
		cancelAnimationFrame(frame.current);
		frame.current = requestAnimationFrame(() => {
			syncLabels();
			placeBubble();
		});
	};
	useEffect(() => () => cancelAnimationFrame(frame.current), []);

	// 칸 간격이 정해지거나 데이터가 바뀌면 최신 주로 붙인다.
	useLayoutEffect(() => {
		const sc = scrollerRef.current;
		if (!sc || !fit) return;
		sc.scrollLeft = sc.scrollWidth;
		syncLabels();
	}, [fit, weeks, syncLabels]);

	useLayoutEffect(() => {
		placeBubble();
	}, [placeBubble, pickedCell, fit]);

	// 바깥을 누르면 닫는다
	useEffect(() => {
		if (!picked) return;
		const onDown = (e: PointerEvent) => {
			if (!scrollerRef.current?.contains(e.target as Node)) setPicked(null);
		};
		document.addEventListener("pointerdown", onDown);
		return () => document.removeEventListener("pointerdown", onDown);
	}, [picked]);

	/** 손가락·포인터 아래 칸 — 칸 사이 간격도 가까운 칸으로 친다(맞히기 쉽게) */
	const cellAt = (x: number, y: number): GrassCell | null => {
		const el = colsRef.current;
		if (!el) return null;
		const r = el.getBoundingClientRect();
		const col = Math.floor((x - r.left + GAP / 2) / pitch);
		const row = Math.floor((y - r.top + GAP / 2) / pitch);
		const cell = weeks[col]?.cells[row];
		return cell && !cell.future ? cell : null;
	};

	/** 키보드로 고른 칸이 보이도록 열 단위로 스크롤 */
	const reveal = (date: string) => {
		const sc = scrollerRef.current;
		const hit = byDate.get(date);
		if (!sc || !hit || !fit) return;
		const first = Math.round(sc.scrollLeft / fit.pitch);
		if (hit.col < first) sc.scrollLeft = hit.col * fit.pitch;
		else if (hit.col > first + fit.cols - 1)
			sc.scrollLeft = (hit.col - fit.cols + 1) * fit.pitch;
	};

	const onKeyDown = (e: React.KeyboardEvent) => {
		const step: Record<string, number> = {
			ArrowUp: -1,
			ArrowDown: 1,
			ArrowLeft: -7,
			ArrowRight: 7,
		};
		let next: string | null = null;
		if (e.key in step) {
			const base = picked ?? today;
			const n = Math.min(
				dayNum(today),
				Math.max(dayNum(firstDate), dayNum(base) + (picked ? step[e.key] : 0)),
			);
			next = ymdOf(n);
		} else if (e.key === "Home") next = firstDate;
		else if (e.key === "End") next = today;
		else if (e.key === "Escape" && picked) {
			setPicked(null);
			e.preventDefault();
			return;
		}
		if (!next) return;
		e.preventDefault();
		setPicked(next);
		reveal(next);
	};

	const style = {
		"--cell": `${pitch - GAP}px`,
		"--pitch": `${pitch}px`,
		"--gap": `${GAP}px`,
		"--pad": `${PAD}px`,
	} as React.CSSProperties;
	const scrollerWidth = fit ? fit.cols * fit.pitch - GAP + 2 * PAD : undefined;

	return (
		<div className="mr-grass" style={style} data-ghost={ghost ? "" : undefined}>
			<div className="mr-grass-body">
				<div className="mr-grass-days" aria-hidden="true">
					{ROW_LABELS.map((l, i) => (
						<span key={i}>{l}</span>
					))}
				</div>
				<div className="mr-grass-track" ref={trackRef}>
					<div
						ref={scrollerRef}
						className="mr-grass-scroll"
						style={{ width: scrollerWidth }}
						onScroll={onScroll}
						{...(ghost
							? // 빈 상태 미리보기 — 스크롤 영역이라도 포커스·보조기기에서 빼 둔다
								{ "aria-hidden": true, inert: true }
							: {
									role: "group",
									tabIndex: 0,
									"aria-label": "날짜별 참여 잔디",
									"aria-describedby": hintId,
									onKeyDown,
								})}
					>
						<div className="mr-grass-grid">
							<div className="mr-grass-months" aria-hidden="true">
								{months.map((m) => (
									<span
										key={m.col}
										data-month-col={m.col}
										style={{ left: m.col * pitch }}
									>
										{m.text}
									</span>
								))}
							</div>
							<div
								ref={colsRef}
								className="mr-grass-cols"
								aria-hidden="true"
								onPointerDown={
									ghost
										? undefined
										: (e) => {
												pointerKind.current = e.pointerType;
											}
								}
								onClick={
									ghost
										? undefined
										: (e) => {
												const c = cellAt(e.clientX, e.clientY);
												if (!c) return;
												// 마우스는 이미 올려서 보고 있으니 누르면 그대로 둔다. 터치는 같은 칸을 다시 누르면 닫는다.
												const mouse = pointerKind.current === "mouse";
												setPicked((p) =>
													p === c.date && !mouse ? null : c.date,
												);
											}
								}
								onPointerMove={
									ghost
										? undefined
										: (e) => {
												if (e.pointerType !== "mouse") return;
												const c = cellAt(e.clientX, e.clientY);
												if (c && c.date !== picked) setPicked(c.date);
											}
								}
								onPointerLeave={
									ghost
										? undefined
										: (e) => {
												if (e.pointerType === "mouse") setPicked(null);
											}
								}
							>
								{weeks.map((w) => (
									<div key={w.start} className="mr-grass-col">
										{w.cells.map((c) => (
											<i
												key={c.date}
												className="mr-grass-cell"
												data-date={c.future ? undefined : c.date}
												data-level={c.future ? undefined : c.level}
												data-future={c.future ? "" : undefined}
												data-today={c.date === today ? "" : undefined}
												data-picked={picked === c.date ? "" : undefined}
											/>
										))}
									</div>
								))}
							</div>
						</div>
					</div>
				</div>
			</div>

			{!ghost && (
				<>
					<p id={hintId} className="sr-only">
						방향키로 날짜를 옮기면 그날 경기 수를 읽어 줘요.
					</p>
					<p className="sr-only" aria-live="polite">
						{pickedCell
							? `${fullDay(pickedCell.date, today)}, ${gamesText(pickedCell)}`
							: ""}
					</p>
					{pickedCell && (
						<div ref={bubbleRef} className="mr-grass-bubble" aria-hidden="true">
							<strong>{gamesText(pickedCell)}</strong>
							<span>{fullDay(pickedCell.date, today)}</span>
						</div>
					)}
				</>
			)}
		</div>
	);
}

/** 잔디 진하기 범례 — 적음 ▢▢▢▢▢ 많음 */
export function GrassLegend() {
	return (
		<div
			className="mr-grass-legend"
			role="img"
			aria-label="하루 경기 수 범례: 없음, 1–2경기, 3–4경기, 5–6경기, 7경기 이상"
		>
			<span aria-hidden="true">적음</span>
			{LEGEND.map((l) => (
				<i
					key={l}
					className="mr-grass-cell"
					data-level={l}
					aria-hidden="true"
				/>
			))}
			<span aria-hidden="true">많음</span>
		</div>
	);
}
