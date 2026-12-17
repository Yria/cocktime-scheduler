import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Gender, PlayerSkills } from "../../types";
import type {
	AttendanceRow,
	CarpoolRole,
	SessionRow,
} from "../../lib/supabase/types";
import { fmtClock, fmtRange } from "../../lib/schedule/timeFmt";
import { isLatePoolArrival, latePoolCutoffMs } from "../../lib/schedule/latePool";
import { waitDisplay, guestCapForSession, splitConfirmedByCapacity, freepassSummary } from "../../lib/schedule/waitStatus";
import { fetchTicketOptions, type TicketOptions } from "../../lib/supabase/waitPoints";
import {
	OPEN_DELAY_MINUTES,
	cancelStrikeRisk,
	eventClockMs,
	fmtDelayHM,
	fmtKoClock,
	revealDayLabel,
	type CancelStrikeInfo,
} from "../../lib/schedule/openDelay";
import { useWaitPointStore } from "../../store/waitPointStore";
import { openPlaceMap, type PlaceMapTarget } from "../../lib/kakaoMap";
import GuestSection from "./GuestSection";
import LateArrivalSlider from "./LateArrivalSlider";
import MealPlaceLink from "../shared/MealPlaceLink";
import ParticipantStack from "../shared/ParticipantStack";
import CarpoolAnnounceBuilder from "./carpool/CarpoolAnnounceBuilder";
import SessionParticipantsModal from "./SessionParticipantsModal";
import ConfirmDialog from "../common/ConfirmDialog";

/**
 * 식사 세그먼트(참여·안 먹음)가 카풀 3등분 칸과 **정확히 같은 폭**이 되게 하는 flex-basis.
 *
 * 카풀은 트랙 하나가 줄 전체 폭 W 를 쓰고 그 안에서 3등분된다:
 *   W = padding(2+2) + 3C + gap(2+2)  →  C = (W - 8) / 3
 * 식사는 [세그먼트 2칸] + [알약 1칸] 이라 세그먼트가 가져야 할 폭은
 *   A = 2C + padding(4) + gap(2) = 2C + 6
 * 이므로 basis 를 아래 calc 로 고정하고(100% = 래퍼 폭 = W), 알약은 flex:1 로 남은 폭을 받으면
 * 그 값이 정확히 C 가 된다(W - 2 - A = C). 래퍼 gap 을 트랙 내부와 같은 2px 로 둔 것이 전제 —
 * ctl-row 의 10px gap 을 그대로 쓰면 칸이 3~4px 어긋난다(그래서 래퍼로 한 번 더 감싼다).
 */
const MEAL_SEG_BASIS = "0 0 calc((100% - 8px) / 3 * 2 + 6px)";

/**
 * 신규회원 2주 유예 중인 사람에게 붙이는 사전 안내. 프리패스는 **부과 없는 일정 + 초과 2명**
 * 조건부라 단정하지 않는다("접수될 수 있어요") — 클라이언트는 일정의 부과 여부를 신뢰성 있게
 * 알 수 없다(비활성 장소는 목록에서 걸러져 '장소 없음'과 구분되지 않는다).
 */
const NEWBIE_GRACE_HINT = " 신규 회원 기간이라 만석이어도 참여로 접수될 수 있어요.";

interface Props {
	session: SessionRow;
	placeName: string | null;
	/** 모임 장소 지도 열기 타깃(웹+앱 스킴). 있으면 장소명을 탭하면 카카오맵(모바일=네이티브 앱)이 열린다. */
	placeMapTarget?: PlaceMapTarget | null;
	/** 이 세션의 참석 행(취소 제외) */
	attendances: AttendanceRow[];
	memberId: string | null;
	isAdmin: boolean;
	/** 시작 시각이 지난 open 일정 — 맨 위로 분리·하이라이트 + "진행중" 배지 */
	isLive: boolean;
	/** 세션시작 버튼 노출 조건 — 시작 10분 전부터(open, 미종료). isLive와 별개. */
	canStart: boolean;
	/** 참여(참석하기) 가능 — 모집중/진행중이고 종료 전. active 여도 종료 전이면 늦참 입장 허용. */
	joinable: boolean;
	/** 예정 시간의 2/3 지점(정원 외 늦참 경계) 이후 — 입장 시 '완전 늦참' 확인 다이얼로그. */
	lateJoin: boolean;
	busy: boolean;
	/** 참석 신청. useTicket=true 면 만석일 때 우선참여권(포인트 7점)으로 정원 외 자리를 산다. */
	onJoin: (useTicket?: boolean) => void;
	/** 내가 신규회원 2주 유예 중인가 — 사전 안내 문구에 "만석이어도 참여될 수 있다"를 덧붙인다. */
	myNewbieGrace?: boolean;
	onCancel: () => void;
	onStartSession: () => void;
	onSetCarpool: (role: CarpoolRole) => void;
	/** 정모 식사(회식) 참여 여부 — 정모 + 식사 체크 회차에서만 노출. 기본 참여. */
	onSetMeal: (joining: boolean) => void;
	/** 내가 데려온 게스트의 식사 참여 여부(게스트는 계정이 없어 초대 회원이 대신 고른다). */
	onSetGuestMeal: (guestMemberId: string, joining: boolean) => void;
	/** 늦참 도착 오프셋(분) 설정 — 8시 경계를 넘지 않는 같은 존 내 이동(상태 불변, 디바운스). */
	onSetLate: (minutes: number) => void;
	/** 8시 경계 전환(정원 외 늦참 진입/복귀) 적용 — 확인 후 호출. status·정원 재동기화 포함. */
	onApplyLatePool: (minutes: number) => Promise<{ ok: boolean; error?: string }>;
	/** 게스트 신청(성공/실패 반환). */
	onAddGuest: (guest: { name: string; gender: Gender; skills: PlayerSkills }) => Promise<{ ok: boolean; error?: string }>;
	/** 게스트 취소(초대 회원 본인). */
	onCancelGuest: (guestMemberId: string) => void;
	/** 정모 회차: 대진표·안내 페이지로 진입. */
	onOpenNotice?: () => void;
	/**
	 * 늦은 취소·노쇼 지연으로 지금 이 회차 신청이 막혀 있으면 풀리는 시각(ms). 있으면 [참석하기] 대신
	 * '19:00부터 신청'(비활성)을 그린다. 서버(join_delayed)가 진실이고 이건 헛탭을 줄이는 보조일 뿐이다.
	 * 홈의 시계가 그 시각을 넘기면 null 로 바뀌어 버튼이 저절로 돌아온다.
	 */
	joinDelayedUntilMs?: number | null;
	/** 이 회차에서 늦은 취소가 기록되는가(대관비 없는 회차) — 참여 취소 다이얼로그의 추가 안내 여부. 잠금 범위와는 별개. */
	openDelayScope?: boolean;
	/** 늦은 취소·노쇼 규칙 공지 열기(취소 다이얼로그의 '자세히 보기'). 없으면 링크를 그리지 않는다. */
	onOpenDelayInfo?: () => void;
}

export default function ScheduleCard({
	session: s,
	placeName,
	placeMapTarget,
	attendances,
	memberId,
	isAdmin,
	isLive,
	canStart,
	joinable,
	lateJoin,
	busy,
	onJoin,
	myNewbieGrace = false,
	onCancel,
	onStartSession,
	onSetCarpool,
	onSetMeal,
	onSetGuestMeal,
	onSetLate,
	onApplyLatePool,
	onAddGuest,
	onCancelGuest,
	onOpenNotice,
	joinDelayedUntilMs = null,
	openDelayScope = false,
	onOpenDelayInfo,
}: Props) {
	// 처리 중이 길어지면(공개 직후 서버 몰림) 눌렸다는 사실과 기다리는 중임을 문구로 알린다.
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		if (!busy) return;
		const t = setTimeout(() => setSlow(true), 3000);
		return () => {
			clearTimeout(t);
			setSlow(false);
		};
	}, [busy]);
	const [showParticipants, setShowParticipants] = useState(false);
	const [showCarpoolBuilder, setShowCarpoolBuilder] = useState(false);
	// 참여취소 재확인 — 연 시각(ms)을 담는다. 늦은 취소 안내는 '지금 누르면'을 판정해야 하는데 렌더 중에
	// 시계를 읽지 않으려고 버튼을 누른 순간의 시각을 고정해 쓴다. 열어 둔 사이 기록 구간에 들어서면
	// [참여 취소]를 누를 때 다시 판정해 경고를 보여 주고 한 번 더 묻는다(escalatedToNow).
	const [cancelAskAt, setCancelAskAt] = useState<number | null>(null);
	// 완전 늦참(2/3 지점 이후) 입장 확인 대기
	const [showLateJoinConfirm, setShowLateJoinConfirm] = useState(false);
	// 정원외늦참 '진입' 확인 대기 — { 후보 오프셋, 연 시각 }. null=대기 없음.
	// (복귀·같은 존 이동은 모달 없이 바로 적용하므로 진입 케이스만 여기 담긴다.)
	// askedAt: 확정 자리를 늦참으로 옮기는 것도 시작 1시간 전부터는 늦은 취소라 취소 다이얼로그와 같이 판정한다.
	const [pendingLate, setPendingLate] = useState<{
		minutes: number;
		askedAt: number;
	} | null>(null);
	const [lateBusy, setLateBusy] = useState(false);
	// 우선참여권 사용 확인 대기 — 서버(wait_ticket_options)가 "쓸 수 있다"고 답한 경우에만 채워진다.
	const [ticketAsk, setTicketAsk] = useState<TicketOptions | null>(null);
	// 티켓 사용 가능 여부를 서버에 묻는 동안(신청 버튼 왕복) — 버튼을 눌린 상태로 잡아 둔다.
	const [ticketChecking, setTicketChecking] = useState(false);
	const pointStatus = useWaitPointStore((st) => st.status);
	const confirmed = attendances.filter((a) => a.status === "confirmed");
	const waiting = attendances.filter((a) => a.status === "waitlisted");
	const latePool = attendances.filter((a) => a.status === "late_pool");
	// 게스트 확정 상한 — 주말 무제한/평일 2(서버 session_guest_cap 미러).
	const guestCap = guestCapForSession(s.scheduled_at);
	// 정원 외 확정(만석일 때 들어온 운영진 · 신규회원)은 사유별로 따로 표기한다.
	//   split.counted = 정원을 소비하는 확정 인원 = "확정 N/정원 M" 의 N(서버 confirmed_count 와 같다).
	const split = splitConfirmedByCapacity(attendances, s.capacity);
	const freepass = freepassSummary(split);
	// 인라인 스택 — 확정자 우선, 대기자, 정원 외 늦참 순으로 채움(초과분 +N 은 ParticipantStack)
	const roster = [...confirmed, ...waiting, ...latePool];
	const mine = memberId
		? attendances.find((a) => a.member_id === memberId)
		: undefined;
	// 본인 참석 행은 항상 회원(invited_by=null)이라 게이트가 찼어도 queue 순번(막힌 게스트 제외)으로 나온다.
	const myWait =
		mine?.status === "waitlisted" ? waitDisplay(attendances, mine, guestCap) : null;
	const isOpen = s.status === "open";
	const isActive = s.status === "active";
	// 참여 버튼 탭. 우선순위가 곧 정책이다:
	//   ① 완전 늦참(2/3 지점 이후)이 티켓보다 앞선다 — 어차피 정원 외 late_pool 로 들어가므로
	//      포인트를 쓸 이유가 없다. 여기서 티켓을 물어보면 7점을 헛되이 쓰게 만든다.
	//   ② 티켓이 없으면 그냥 신청.
	//   ③ 티켓이 있으면 **서버에** 이 회차에서 쓸 수 있는지 묻고, 'ok' 일 때만 확인 다이얼로그를 띄운다.
	//      (만석 여부·다른 사람의 티켓 사용량·프리패스 자격은 클라 스토어에 없다.)
	const handleJoinClick = async () => {
		if (lateJoin) {
			setShowLateJoinConfirm(true);
			return;
		}
		if (!pointStatus?.hasTicket) {
			onJoin();
			return;
		}
		setTicketChecking(true);
		const opts = await fetchTicketOptions(s.id);
		setTicketChecking(false);
		if (opts?.reason === "ok") setTicketAsk(opts);
		else onJoin();   // 쓸 수 없는 회차면 조용히 일반 신청 — 물어봐야 할 것이 없다.
	};
	const canDrive = attendances.filter(
		(a) => a.carpool_role === "can_drive",
	).length;
	const needRide = attendances.filter(
		(a) => a.carpool_role === "need_ride",
	).length;
	const attending = mine != null && mine.status !== "cancelled";
	// 정모 식사 체크 노출 — 정모 + 회차 토글이 둘 다 켜져 있을 때(서버 RPC 게이트와 동일 조건).
	const mealOn = s.is_regular && s.meal_enabled;
	// 대진표 본문이 실제로 있는지 — 없으면 '대진표 보기' 버튼을 띄우지 않는다.
	const hasNotice = Boolean(s.notice_md?.trim());
	// 식사 인원 = 실제로 오는 사람(확정 + 정원 외 늦참) 중 참여. 대기자는 승격돼야 오므로 제외.
	const mealJoin = [...confirmed, ...latePool].filter(
		(a) => a.meal_joining,
	).length;

	// 지금(nowMs) 내 참석을 빼면(취소·확정 → 정원 외 늦참) 늦은 취소로 기록되나 — 서버 트리거 미러.
	const strikeRiskAt = (nowMs: number) =>
		cancelStrikeRisk({
			status: mine?.status,
			confirmedAt: mine?.confirmed_at,
			scheduledAt: s.scheduled_at,
			opFree: openDelayScope,
			nowMs,
		});
	// 다이얼로그를 연 뒤 기록 구간(now)에 들어섰나 — 그렇다면 그대로 실행하지 않고 경고를 보여 다시 묻는다
	// (예: 16:59:30 에 열어 17:00:10 에 누름, 확정 1시간 유예가 열어 둔 사이 끝남).
	const escalatedToNow = (askedAt: number, nowMs: number) =>
		strikeRiskAt(nowMs).risk === "now" && strikeRiskAt(askedAt).risk !== "now";

	// 늦참 슬라이더 표시값 — 경계 확인 대기 중이면 후보값을 미리 보여준다(확정 전까지 서버 미반영).
	const committedLate = mine?.late_minutes ?? 0;
	const sliderLate = pendingLate ? pendingLate.minutes : committedLate;
	// 정원 외 풀 경계 시각(후반 2/3 지점) — 확인 다이얼로그 문구용. 예) 6~9시 세션이면 8시.
	const poolCutoffMs = latePoolCutoffMs(s.scheduled_at, s.ends_at);
	const poolCutoffClock =
		poolCutoffMs != null
			? fmtClock(new Date(poolCutoffMs).toISOString())
			: null;

	// 슬라이더 조작 →
	//  · 정원외늦참 '진입'(일반→풀): 확인 다이얼로그로 게이팅.
	//  · '복귀'(풀→일반): 모달 없이 바로 전환 적용(정원 여유면 확정, 없으면 대기).
	//  · 같은 존 내 시간 조정: 오프셋만 반영.
	const handleSlide = (minutes: number) => {
		if (!s.scheduled_at) {
			onSetLate(minutes);
			return;
		}
		const wasPool = mine?.status === "late_pool";
		const willPool = isLatePoolArrival(s.scheduled_at, s.ends_at, minutes);
		if (wasPool === willPool) {
			onSetLate(minutes);
			return;
		}
		if (willPool) {
			setPendingLate({ minutes, askedAt: eventClockMs() }); // 진입 — 확인(연 순간의 시각)
		} else {
			void applyLate(minutes); // 복귀 — 바로 적용
		}
	};
	// 전환 RPC 실행(진입 확인 후 / 복귀 즉시 공용). 실패 시 알림, 성공 시 대기(pending) 해제.
	const applyLate = async (minutes: number) => {
		setLateBusy(true);
		const res = await onApplyLatePool(minutes);
		setLateBusy(false);
		if (!res.ok) {
			alert(res.error ?? "늦참 설정에 실패했습니다.");
			return false;
		}
		return true;
	};
	const confirmLate = async (atMs: number) => {
		if (!pendingLate) return;
		if (escalatedToNow(pendingLate.askedAt, atMs)) {
			setPendingLate({ ...pendingLate, askedAt: atMs }); // 경고를 띄워 다시 묻는다
			return;
		}
		const ok = await applyLate(pendingLate.minutes);
		// 성공해야 다이얼로그를 닫는다(실패면 유지 — 슬라이더 원복 방지).
		if (ok) setPendingLate(null);
	};

	return (
		<div
			className={
				isLive
					? "bg-white dark:bg-[rgba(30,30,35,0.92)]"
					: "bg-white dark:bg-[rgba(30,30,35,0.8)] border border-[rgba(0,0,0,0.06)] dark:border-[rgba(255,255,255,0.1)]"
			}
			style={{
				borderRadius: 12,
				padding: "14px 16px",
				...(isLive
					? {
							border: "1.5px solid #2c7a57",
							boxShadow: "0 4px 18px rgba(44,122,87,0.28)",
						}
					: null),
			}}
		>
			<div className="flex items-start justify-between gap-2">
				<div className="flex flex-col gap-1 min-w-0">
					<div className="flex items-center gap-2">
						<span
							className="text-strong truncate"
							style={{ fontSize: 15, fontWeight: 700 }}
						>
							{fmtRange(s.scheduled_at, s.ends_at)}
						</span>
						{s.status === "active" && (
							<span
								style={{
									fontSize: 10,
									fontWeight: 700,
									color: "#30d158",
									background: "rgba(52,199,89,0.12)",
									padding: "2px 6px",
									borderRadius: 5,
								}}
							>
								진행중
							</span>
						)}
						{s.is_regular && (
							<span
								style={{
									fontSize: 10,
									fontWeight: 800,
									color: "#fff",
									background: "#2c7a57",
									padding: "2px 7px",
									borderRadius: 5,
									letterSpacing: "0.02em",
								}}
							>
								정모
							</span>
						)}
					</div>
					{placeMapTarget ? (
						<a
							href={placeMapTarget.webUrl}
							target="_blank"
							rel="noopener noreferrer"
							onClick={(e) => {
								e.stopPropagation();
								e.preventDefault();
								openPlaceMap(placeMapTarget);
							}}
							aria-label={`${placeName ?? "모임 장소"} 지도 열기`}
							className="text-muted inline-flex items-center gap-1 w-fit rounded-full bg-black/[0.05] dark:bg-white/[0.08] active:opacity-70 transition-opacity"
							style={{ fontSize: 12, fontWeight: 500, padding: "3px 10px", marginLeft: -2 }}
						>
							<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
								<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
								<circle cx="12" cy="10" r="2.6" />
							</svg>
							<span className="truncate" style={{ maxWidth: 180 }}>{placeName ?? "모임 장소"}</span>
							<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.65 }}>
								<path d="m9 18 6-6-6-6" />
							</svg>
						</a>
					) : (
						<span className="text-faint" style={{ fontSize: 12.5 }}>
							{placeName ?? "장소 미정"}
						</span>
					)}
				</div>
			</div>

			{/* 정모: 대진표·안내 진입 — 본문(notice_md)이 실제로 작성된 회차에만.
			    빈 채로 버튼을 띄우면 눌러도 "준비 중" 만 나와 헛걸음이 된다. */}
			{s.is_regular && onOpenNotice && hasNotice && (
				<button
					type="button"
					onClick={onOpenNotice}
					className="flex items-center justify-between w-full mt-3"
					style={{
						background: "rgba(44,122,87,0.1)",
						border: "1px solid rgba(44,122,87,0.25)",
						borderRadius: 10,
						padding: "9px 13px",
						cursor: "pointer",
					}}
				>
					<span
						style={{ fontSize: 13.5, fontWeight: 700, color: "#2c7a57" }}
					>
						🏸 대진표 · 안내 보기
					</span>
					<ChevronRight size={17} color="#2c7a57" />
				</button>
			)}

			{/* 참석 현황 + 버튼 */}
			<div className="flex items-center justify-between mt-3 pt-3 border-t border-[rgba(0,0,0,0.06)] dark:border-[rgba(255,255,255,0.08)]">
				<span
					className="text-muted"
					style={{ fontSize: 12.5, fontWeight: 600 }}
				>
					확정 {split.counted.length}
					{s.capacity != null ? `/${s.capacity}` : ""}명
					{freepass ? ` (${freepass})` : ""}
					{waiting.length > 0 ? ` · 대기 ${waiting.length}` : ""}
					{latePool.length > 0 ? ` · 늦참 ${latePool.length}` : ""}
					{mealOn ? ` · 식사 ${mealJoin}` : ""}
				</span>

				{isOpen || isActive ? (
					mine?.status === "confirmed" ? (
						<div className="flex items-center gap-2">
							<span style={statusBadge("#30d158", "rgba(52,199,89,0.14)")}>
								<span style={statusDot("#30d158")} />
								참석 중
							</span>
							<button
								type="button"
								onClick={() => setCancelAskAt(Date.now())}
								disabled={busy}
								style={chipBtn("#ef4444", busy)}
							>
								{busy ? "처리 중…" : "취소"}
							</button>
						</div>
					) : mine?.status === "waitlisted" ? (
						<div className="flex items-center gap-2">
							<span style={statusBadge("#f59e0b", "rgba(245,158,11,0.14)")}>
								<span style={statusDot("#f59e0b")} />
								{myWait?.kind === "guestCap"
									? "게스트 정원 대기"
									: `대기 ${myWait?.rank ?? 0}번째`}
							</span>
							<button
								type="button"
								onClick={() => setCancelAskAt(Date.now())}
								disabled={busy}
								style={chipBtn("#ef4444", busy)}
							>
								{busy ? "처리 중…" : "취소"}
							</button>
						</div>
					) : mine?.status === "late_pool" ? (
						<div className="flex items-center gap-2">
							<span style={statusBadge("var(--late-pool)", "rgba(139,92,246,0.16)")}>
								<span style={statusDot("var(--late-pool)")} />
								🌙 정원 외 늦참
							</span>
							<button
								type="button"
								onClick={() => setCancelAskAt(Date.now())}
								disabled={busy}
								style={chipBtn("#ef4444", busy)}
							>
								{busy ? "처리 중…" : "취소"}
							</button>
						</div>
					) : joinable && joinDelayedUntilMs != null ? (
						// 늦은 취소·노쇼 지연 중 — 공개 1시간 뒤에 열린다. 누를 수 없음을 버튼 모양으로 보인다.
						<button
							type="button"
							disabled
							aria-label={`늦은 취소·노쇼 기록으로 ${fmtDelayHM(joinDelayedUntilMs)}부터 신청할 수 있어요`}
							className="text-muted"
							style={{
								fontSize: 13,
								fontWeight: 700,
								background: "rgba(100,116,139,0.12)",
								border: "none",
								borderRadius: 8,
								padding: "7px 12px",
								cursor: "not-allowed",
							}}
						>
							{fmtDelayHM(joinDelayedUntilMs)}부터 신청
						</button>
					) : joinable ? (
						<button
							type="button"
							onClick={() => void handleJoinClick()}
							disabled={busy || ticketChecking}
							style={{
								fontSize: 13,
								fontWeight: 700,
								color: "#fff",
								background:
									busy || ticketChecking ? "rgba(11,132,255,0.5)" : "#0b84ff",
								border: "none",
								borderRadius: 8,
								padding: "7px 16px",
								cursor: busy || ticketChecking ? "not-allowed" : "pointer",
							}}
						>
							{busy ? (slow ? "신청 중… 잠시만요" : "신청 중…") : ticketChecking ? "확인 중…" : "참석하기"}
						</button>
					) : (
						<span className="text-faint" style={{ fontSize: 12 }}>
							모집 마감
						</span>
					)
				) : (
					<span
						className="text-faint"
						style={{ fontSize: 12 }}
					>
						모집 마감
					</span>
				)}
			</div>

			{/* 대기 포인트 적립은 중단됐다(20261130000000) — 대기자에게 '+1P' 진행도를 보이지 않는다. */}

			{/* 참가자 아바타 스택 — 탭하면 전체 목록 모달 */}
			{roster.length > 0 && (
				<button
					type="button"
					onClick={() => setShowParticipants(true)}
					className="flex items-center gap-2 mt-2.5 w-full"
					style={{
						background: "none",
						border: "none",
						padding: 0,
						cursor: "pointer",
					}}
					aria-label="참가자 목록 보기"
				>
					<ParticipantStack roster={roster} />
					<ChevronRight
						size={16}
						className="ml-auto text-[#c0c6cf] dark:text-[rgba(235,235,245,0.35)]"
					/>
				</button>
			)}

			{/* 카풀 의향 (참석자) — 카풀 사용 일정에서만. 늦참 슬라이더와 통일된 세그먼트 컨트롤. */}
			{attending && s.carpool_enabled && (
				<div className="ctl-row">
					<span className="ctl-label">카풀</span>
					<div className="ctl-seg">
						{(["can_drive", "need_ride", "none"] as const).map((r) => {
							const active = (mine?.carpool_role ?? "none") === r;
							const fill =
								r === "can_drive"
									? "#2c7a57"
									: r === "need_ride"
										? "#b4762b"
										: "#94a3b8";
							return (
								<button
									key={r}
									type="button"
									onClick={() => onSetCarpool(r)}
									disabled={busy}
									className={active ? "on" : ""}
									style={active ? { background: fill } : undefined}
								>
									{r === "can_drive"
										? "운전 가능"
										: r === "need_ride"
											? "탑승 필요"
											: "안 함"}
								</button>
							);
						})}
					</div>
				</div>
			)}

			{/* 식사(회식) 참여 (참석자) — 정모 + 식사 체크 회차에서만. 카풀과 같은 세그먼트 컨트롤.
			    기본이 '참여'라 미선택 상태가 따로 없다(안 먹는 사람만 '안 먹음'으로 바꾼다). */}
			{/* 한 줄에 [참여 | 안 먹음] + 가게 — 카풀 줄의 3등분 격자에 폭을 맞춘다: 세그먼트가 2칸분
			    (flex:2, 내부 2버튼이 각 1칸), 가게가 1칸분(flex:1). 가게는 트랙 안에 넣지 않고
			    기존 알약 디자인 그대로 옆에 둔다. 가게가 없으면 세그먼트가 카풀처럼 풀폭(flex:1).
			    선택은 참석자만, 가게는 참석 여부와 무관하게 노출(어디서 먹는지 알아야 참여를 정한다). */}
			{mealOn && (attending || s.meal_place) && (
				<div className="ctl-row">
					<span className="ctl-label">식사</span>
					{attending ? (
						// 카풀 트랙과 같은 폭(flex:1)을 잡고, 내부를 트랙과 같은 gap 2px 로 나눈다.
						// 가게가 없으면 세그먼트가 그대로 풀폭(flex:1) — 카풀과 동일한 모습.
						<div
							style={{ flex: 1, display: "flex", gap: 2, minWidth: 0 }}
						>
							<div
								className="ctl-seg"
								style={s.meal_place ? { flex: MEAL_SEG_BASIS } : undefined}
							>
								{([true, false] as const).map((v) => {
									const active = (mine?.meal_joining ?? true) === v;
									return (
										<button
											key={String(v)}
											type="button"
											onClick={() => onSetMeal(v)}
											disabled={busy}
											className={active ? "on" : ""}
											style={
												active
													? { background: v ? "#2c7a57" : "#94a3b8" }
													: undefined
											}
										>
											{v ? "참여" : "안 먹음"}
										</button>
									);
								})}
							</div>
							<MealPlaceLink
								name={s.meal_place}
								lat={s.meal_place_lat}
								lng={s.meal_place_lng}
								variant="card"
							/>
						</div>
					) : (
						<MealPlaceLink
							name={s.meal_place}
							lat={s.meal_place_lat}
							lng={s.meal_place_lng}
						/>
					)}
				</div>
			)}

			{/* 늦참 체크 (참석자) — 시작·종료가 정해진 open 일정에서만. 8시 경계는 handleSlide가 게이팅. */}
			{attending && isOpen && s.scheduled_at && s.ends_at && (
				<LateArrivalSlider
					scheduledAt={s.scheduled_at}
					endsAt={s.ends_at}
					value={sliderLate}
					disabled={busy || lateBusy || pendingLate != null}
					onChange={handleSlide}
				/>
			)}

			{/* 운영자: 카풀 공지 빌더 진입 */}
			{isAdmin && s.carpool_enabled && (canDrive > 0 || needRide > 0) && (
				<button
					type="button"
					onClick={() => setShowCarpoolBuilder(true)}
					className="btn-tint-blue mt-2"
				>
					🚗 카풀 공지 만들기
				</button>
			)}

			{/* 게스트 신청 + 내가 데려온 게스트 목록 */}
			<GuestSection
				attendances={attendances}
				memberId={memberId}
				isOpen={isOpen}
				attending={attending}
				busy={busy}
				guestCap={guestCap}
				mealOn={mealOn}
				onAddGuest={onAddGuest}
				onCancelGuest={onCancelGuest}
				onSetGuestMeal={onSetGuestMeal}
			/>

			{/* 참여취소 재확인 — 실수 취소 방지(대기/참석/정원 외 늦참 문구 분기).
			    대관비 없는 회차의 확정자에게는 늦은 취소·노쇼 지연 안내를 한 줄 덧붙인다(cancelDelayNote). */}
			{cancelAskAt != null && (
				<ConfirmDialog
					title="참여를 취소할까요?"
					message={
						<>
							{mine?.status === "waitlisted"
								? "대기 신청이 취소됩니다."
								: mine?.status === "late_pool"
									? "정원 외 늦참 신청이 취소됩니다."
									: "참석 신청이 취소됩니다. 대기자가 있으면 자동으로 승급될 수 있어요."}
							{cancelDelayNote(
								strikeRiskAt(cancelAskAt),
								cancelAskAt,
								onOpenDelayInfo
									? () => {
											setCancelAskAt(null);
											onOpenDelayInfo();
										}
									: undefined,
								"cancel",
							)}
						</>
					}
					confirmLabel="참여 취소"
					cancelLabel="닫기"
					tone="danger"
					onConfirm={() => {
						const t = Date.now();
						if (escalatedToNow(cancelAskAt, t)) {
							setCancelAskAt(t); // 연 사이 기록 구간에 들어섰다 — 경고를 보여 주고 다시 묻는다
							return;
						}
						setCancelAskAt(null);
						onCancel();
					}}
					onCancel={() => setCancelAskAt(null)}
					onDismiss={() => setCancelAskAt(null)}
				/>
			)}

			{/* 완전 늦참(2/3 지점 이후) 입장 재확인 — 정상 접수(자리 있으면 확정, 없으면 대기)임을 안내. */}
			{showLateJoinConfirm && (
				<ConfirmDialog
					title="완전 늦참으로 참여할까요?"
					message={`이미 예정 시간의 2/3${
						poolCutoffClock ? `(${poolCutoffClock})` : ""
					}가 지났어요. 자리가 있으면 바로 참여하고, 없으면 대기로 접수돼요.${
						myNewbieGrace ? NEWBIE_GRACE_HINT : ""
					}`}
					confirmLabel="참여하기"
					cancelLabel="닫기"
					onConfirm={() => {
						setShowLateJoinConfirm(false);
						onJoin();
					}}
					onCancel={() => setShowLateJoinConfirm(false)}
					onDismiss={() => setShowLateJoinConfirm(false)}
				/>
			)}

			{/* 우선참여권 사용 재확인 — 서버가 'ok' 로 답한 경우에만 뜬다.
			    7점이 한 번에 나가고 경기 시작 뒤 취소·불참 시 돌아오지 않는다는 사실을 반드시 먼저 알린다. */}
			{ticketAsk && (
				<ConfirmDialog
					title="우선참여권을 쓸까요?"
					message={`만석이지만 정원 외 자리로 바로 확정돼요. 이 회차에 남은 우선참여 자리는 ${
						ticketAsk.sessionCap - ticketAsk.used
					}/${ticketAsk.sessionCap} 이에요. 포인트 ${
						ticketAsk.cost
					}점이 모두 쓰이고, 경기가 시작된 뒤에 취소하거나 오지 않으면 돌려받지 못해요(시작 전 취소나 확정 후 1시간 안의 취소는 당일이어도 전액 돌려드려요). 포인트 적립은 중단돼 돌려받지 못한 포인트는 다시 모을 수 없어요.`}
					confirmLabel="우선참여권 사용"
					// 두 버튼 모두 **행동**이다 — 사용자가 이미 [참석하기]를 눌러 참여 의사를 밝혔으므로
					// 아래 버튼은 '취소'가 아니라 '포인트 안 쓰고 대기로 접수'다. 그래서 라벨도 행동으로 쓴다.
					// 배경 탭·Esc(onDismiss)는 이 앱의 모든 다이얼로그와 같이 **아무 일도 하지 않는다**
					// — 실수 탭으로 대기 신청이 생기지 않게.
					cancelLabel="대기로 신청"
					busy={busy}
					busyLabel="처리 중…"
					onConfirm={() => {
						setTicketAsk(null);
						onJoin(true);
					}}
					onCancel={() => {
						setTicketAsk(null);
						onJoin(false);
					}}
					onDismiss={() => setTicketAsk(null)}
				/>
			)}

			{/* 정원 외 늦참 '진입' 재확인 — 정원과 별도 접수됨을 명시적으로 통보(복귀는 모달 없이 바로 적용). */}
			{pendingLate && (
				<ConfirmDialog
					title="정원 외 늦참으로 신청할까요?"
					message={
						<>
							{`${
								poolCutoffClock ? `${poolCutoffClock} 이후 도착이라 ` : ""
							}정원과 별도로 접수돼요. 도착했을 때 자리가 있으면 바로 참여하고, 없으면 대기합니다. 정원 확정 인원에는 포함되지 않아요.${
								myNewbieGrace ? NEWBIE_GRACE_HINT : ""
							}${
								mine?.status === "confirmed" && waiting.length > 0
									? " 내 확정 자리는 대기 1순위에게 넘어가요."
									: ""
							}`}
							{/* 확정 자리를 시작 1시간 전부터 늦참으로 옮기면 서버가 늦은 취소로 기록한다. */}
							{cancelDelayNote(
								strikeRiskAt(pendingLate.askedAt),
								pendingLate.askedAt,
								onOpenDelayInfo
									? () => {
											setPendingLate(null);
											onOpenDelayInfo();
										}
									: undefined,
								"latePool",
							)}
						</>
					}
					confirmLabel="늦참으로 신청"
					cancelLabel="닫기"
					busy={lateBusy}
					busyLabel="처리 중…"
					onConfirm={() => void confirmLate(Date.now())}
					onCancel={() => setPendingLate(null)}
					onDismiss={() => setPendingLate(null)}
				/>
			)}

			{/* 세션 시작 버튼: 시작 10분 전부터(=canStart) open 일정에만 노출 */}
			{isAdmin && isOpen && canStart && (
				<button
					type="button"
					onClick={onStartSession}
					disabled={busy}
					style={{
						width: "100%",
						marginTop: 10,
						padding: "10px",
						borderRadius: 9,
						fontSize: 13.5,
						fontWeight: 700,
						color: "#fff",
						background: busy ? "rgba(44,122,87,0.5)" : "#2c7a57",
						border: "none",
						cursor: busy ? "not-allowed" : "pointer",
					}}
				>
					경기 시작
				</button>
			)}

			{showParticipants && (
				<SessionParticipantsModal
					session={s}
					placeName={placeName}
					attendances={attendances}
					memberId={memberId}
					onClose={() => setShowParticipants(false)}
				/>
			)}

			{showCarpoolBuilder && (
				<CarpoolAnnounceBuilder
					session={s}
					placeName={placeName}
					onClose={() => setShowCarpoolBuilder(false)}
				/>
			)}
		</div>
	);
}

/**
 * 참여 취소·정원 외 늦참 진입 다이얼로그에 덧붙이는 늦은 취소·노쇼 안내(대관비 없는 회차의 확정자만).
 * ConfirmDialog 의 message 는 <p> 안에 그려지므로 블록 요소 대신 block 클래스를 준 span 만 쓴다.
 * 기록은 대관비 없는 회차에서만 생기지만(그래서 이 안내도 그 회차에서만 뜬다) 지연은 다음 공개로 열리는
 * 모든 정기 회차에 걸린다(20261218000000) — 그래서 문구에 "대관비 없는 회차"를 넣지 않는다.
 *  - now  : 이 취소(늦참 전환)가 기록된다 — 주황 면으로 강조.
 *  - soon : 언제부터 기록되는지 + 노쇼도 같다는 정보(취소 다이얼로그만).
 *  - grace: 확정 1시간 안이라 이번엔 기록되지 않는다는 짧은 안내(취소 다이얼로그만).
 * latePool 은 now 만 알린다 — 그 전의 늦참 전환은 기록과 무관하고, 결국 와서 참여하면 기록이 빠진다(정시로 되돌려도 같다).
 */
function cancelDelayNote(
	info: CancelStrikeInfo,
	nowMs: number,
	onMore: (() => void) | undefined,
	variant: "cancel" | "latePool",
): React.ReactNode {
	const more = onMore ? (
		<>
			{" "}
			<button
				type="button"
				onClick={onMore}
				style={{
					background: "none",
					border: "none",
					padding: 0,
					color: "#0b84ff",
					fontWeight: 700,
					cursor: "pointer",
					whiteSpace: "nowrap",
				}}
			>
				자세히 보기
			</button>
		</>
	) : null;
	if (info.risk === "now" && info.revealAtMs != null) {
		return (
			<span
				className="block mt-3 text-strong"
				style={{
					background: "rgba(255,149,0,0.14)",
					borderRadius: 10,
					padding: "10px 12px",
					fontWeight: 600,
					wordBreak: "keep-all",
				}}
			>
				{variant === "latePool"
					? "시작 1시간 전이 지나 확정 자리를 정원 외 늦참으로 바꾸면 늦은 취소로 기록돼, "
					: "시작 1시간 전이 지나 취소하면 "}
				{revealDayLabel(info.revealAtMs, nowMs)} {fmtKoClock(info.revealAtMs)} 일정 공개 때 신청이
				1시간 늦은 {fmtKoClock(info.revealAtMs + OPEN_DELAY_MINUTES * 60_000)}부터 열려요.
				{variant === "latePool" ? " 늦게라도 실제로 와서 참여하면 기록은 빠져요." : null}
				{more}
			</span>
		);
	}
	if (variant === "latePool") return null;
	if (info.risk === "soon" && info.cutoffMs != null && info.revealAtMs != null) {
		return (
			<span className="block mt-3 text-muted" style={{ wordBreak: "keep-all" }}>
				회차 시작 1시간 전({fmtDelayHM(info.cutoffMs)})부터는 취소하면{" "}
				{revealDayLabel(info.revealAtMs, nowMs)} 일정 공개 때 신청이 1시간 늦게 열려요. 오지
				못하면 그 전에 취소해 주세요. 취소 없이 안 오셔도(노쇼) 똑같이 적용돼요.
				{more}
			</span>
		);
	}
	if (info.risk === "grace") {
		return (
			<span className="block mt-3 text-muted" style={{ wordBreak: "keep-all" }}>
				확정된 지 1시간이 안 돼 이번 취소는 신청 제한에 들어가지 않아요.
			</span>
		);
	}
	return null;
}

function chipBtn(color: string, busy: boolean): React.CSSProperties {
	return {
		fontSize: 12.5,
		fontWeight: 600,
		color,
		background: "none",
		border: "none",
		cursor: busy ? "not-allowed" : "pointer",
		opacity: busy ? 0.5 : 1,
	};
}

/** 내 참석 상태 배지 — 색 점 + pill 배경으로 "참석 중 / 대기" 를 한눈에 보이게 한다. */
function statusBadge(color: string, bg: string): React.CSSProperties {
	return {
		display: "inline-flex",
		alignItems: "center",
		gap: 5,
		fontSize: 12.5,
		fontWeight: 700,
		color,
		background: bg,
		padding: "5px 11px",
		borderRadius: 999,
		lineHeight: 1,
	};
}

function statusDot(color: string): React.CSSProperties {
	return {
		width: 7,
		height: 7,
		borderRadius: 999,
		background: color,
		flexShrink: 0,
	};
}
