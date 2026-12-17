import { ChevronRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
	OPEN_DELAY_NOTICE_PATH,
	activeDelay,
	fmtKoClock,
	justEndedDelay,
	revealDayLabel,
	strikeReason,
	upcomingDelay,
	type OpenDelayStrike,
} from "../../lib/schedule/openDelay";
import { useOpenDelayStore } from "../../store/openDelayStore";

interface Props {
	/** 홈의 30초 시계 — 공개(18:00)·해제(19:00) 시각을 넘기면 문구가 저절로 바뀌거나 사라진다. */
	nowMs: number;
}

/** 사유는 한 줄만 — 같은 주에 여러 건이어도 제재는 1시간 한 번이라 길게 늘어놓을 이유가 없다. */
const MAX_REASONS = 2;

function reasonLine(strikes: OpenDelayStrike[]): string | null {
	if (strikes.length === 0) return null;
	const shown = strikes.slice(0, MAX_REASONS).map(strikeReason).join(" · ");
	const rest = strikes.length - MAX_REASONS;
	return rest > 0 ? `${shown} 외 ${rest}건` : shown;
}

const activeTitle = (untilMs: number) =>
	`늦은 취소·노쇼 기록이 있어 이번에 열린 회차는 ${fmtKoClock(untilMs)}부터 신청할 수 있어요.`;

/**
 * 내 늦은 취소·노쇼 안내 배너(홈, 일정 목록 위). 본인에게만 보이고 해당이 없으면 아무것도 그리지 않는다.
 *  - 지금 지연 중(공개 ~ 공개+60분): 이번에 열린 회차는 몇 시부터 신청되는지.
 *  - 다음 공개에 반영될 기록이 있음: 그 공개 때 늦게 열린다는 것 + 사유.
 *  - 막 풀림(해제 ~ +10분): "이제 신청할 수 있어요" — 19:00 정각에 배너가 사라지면 아래 일정 카드가 배너
 *    높이만큼 위로 밀려, 잠긴 버튼을 연타하던 손가락이 엉뚱한 걸 누른다. 같은 모양으로 자리를 지킨다.
 * 지연은 그 주에 열린 모든 정기 회차에 걸리므로(20261218000000) 문구에 장소·요일 범위를 넣지 않는다.
 * 기록이 생기는 범위(대관비 없는 회차)는 취소 다이얼로그와 공지가 말한다.
 * 탭하면 규칙 공지로 간다. 좌측 색 스트라이프 대신 면 틴트로만 구분한다(카드 border-left 금지 규약).
 */
export default function OpenDelayBanner({ nowMs }: Props) {
	const navigate = useNavigate();
	const status = useOpenDelayStore((s) => s.status);
	const active = activeDelay(status, nowMs);
	const upcoming = active ? null : upcomingDelay(status, nowMs);
	const ended = active || upcoming ? null : justEndedDelay(status, nowMs);

	let title: string;
	let strikes: OpenDelayStrike[];
	// 막 풀린 상태에서 직전 문구의 자리(줄 수)를 그대로 차지하게 겹쳐 둘 보이지 않는 문구.
	let ghost: string | null = null;
	if (active) {
		title = activeTitle(active.untilMs);
		strikes = active.strikes;
	} else if (upcoming) {
		title = `${revealDayLabel(Date.parse(upcoming.revealAt), nowMs)} 일정 공개 때 신청이 ${fmtKoClock(Date.parse(upcoming.until))}부터 열려요.`;
		strikes = upcoming.strikes;
	} else if (ended) {
		title = "이제 신청할 수 있어요.";
		ghost = activeTitle(Date.parse(ended.until));
		strikes = ended.strikes;
	} else {
		return null;
	}
	const reason = reasonLine(strikes);

	return (
		<button
			type="button"
			onClick={() => navigate(OPEN_DELAY_NOTICE_PATH)}
			className="flex items-center gap-2 w-full text-left active:opacity-70 transition-opacity"
			style={{
				// 지금 막혀 있으면 주황 틴트(행동에 바로 영향), 미리 알림이면 중립 회색 틴트.
				background: active ? "rgba(255,149,0,0.13)" : "rgba(100,116,139,0.1)",
				border: "none",
				borderRadius: 12,
				padding: "11px 12px 11px 14px",
				cursor: "pointer",
			}}
		>
			<span className="flex flex-col gap-0.5 min-w-0 flex-1">
				<span
					className="text-strong"
					style={{ fontSize: 13.5, fontWeight: 700, lineHeight: 1.4, display: "grid", wordBreak: "keep-all" }}
				>
					{/* 같은 칸에 겹쳐 높이 = max(직전 문구, 지금 문구) — 해제 순간 목록이 위로 밀리지 않는다. */}
					{ghost && (
						<span aria-hidden style={{ gridArea: "1 / 1", visibility: "hidden" }}>
							{ghost}
						</span>
					)}
					<span style={{ gridArea: "1 / 1" }}>{title}</span>
				</span>
				{reason && (
					<span className="text-muted" style={{ fontSize: 12, fontWeight: 500 }}>
						{reason}
					</span>
				)}
			</span>
			<ChevronRight size={17} className="text-faint shrink-0" aria-hidden />
		</button>
	);
}
