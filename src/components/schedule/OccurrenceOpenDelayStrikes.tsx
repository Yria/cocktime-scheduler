import { useCallback, useEffect, useState } from "react";
import {
	OPEN_DELAY_EFFECTIVE_FROM,
	fmtMdDow,
	type SessionStrike,
} from "../../lib/schedule/openDelay";
import { fmtHM } from "../../lib/schedule/timeFmt";
import {
	fetchSessionStrikes,
	waiveOpenDelayStrike,
} from "../../lib/supabase/openDelay";
import type { SessionRow } from "../../lib/supabase/types";
import ConfirmDialog from "../common/ConfirmDialog";
import { inputCls, inputStyle } from "../common/fieldStyles";

interface Props {
	occurrence: SessionRow;
}

const EFFECTIVE_FROM_MS = Date.parse(OPEN_DELAY_EFFECTIVE_FROM);
const KIND_LABEL = { late_cancel: "늦은 취소", no_show: "노쇼" } as const;

/** 기록 시각이 회차 날짜와 다르면(자정 넘긴 취소 등) 날짜를 붙인다. */
function eventLabel(s: SessionStrike, sessionDay: string | null): string {
	if (s.kind === "no_show") return KIND_LABEL.no_show;
	const day = fmtMdDow(Date.parse(s.eventAt));
	const hm = fmtHM(s.eventAt);
	return `${KIND_LABEL.late_cancel} ${day === sessionDay ? hm : `${day} ${hm}`}`;
}

function stateLabel(s: SessionStrike): string {
	const reveal = fmtMdDow(Date.parse(s.revealAt));
	switch (s.state) {
		case "pending":
			return `${reveal} ${fmtHM(s.until)}부터 신청`;
		case "applied":
			return `${reveal} 공개에 반영됨`;
		case "joined":
			return "와서 참여해 자동 제외";
		case "void":
			return "회차 취소·미진행으로 자동 제외";
		case "waived":
			return `면제됨${s.waivedBy ? ` · ${s.waivedBy}` : ""}${s.waiveNote ? ` · ${s.waiveNote}` : ""}`;
	}
}

/**
 * 회차 시트의 '신청 지연 기록' — 이 회차에서 생긴 늦은 취소·노쇼 목록과 운영진 [면제].
 *
 * 상태(반영 예정·반영됨·자동 제외·면제)는 서버(open_delay_session_strikes)가 정한다. 합류 예외 같은 판정을
 * 여기에 옮겨 적으면 서버와 어긋날 때 "자동으로 빠진 사람"을 패널티 대상으로 보여 준다.
 * 기록은 시행일(2026-12-21) 이후 회차에서만 생기므로 그 전 회차와 미노출(draft) 회차는 묻지 않는다.
 * (대관비 회차에도 기록이 없지만 장소 판정은 서버 몫이라 클라에서 거르지 않는다 — 시트를 열 때 1회 조회.)
 * 기록이 없거나 조회가 실패하면(DB 배포 전 404 포함) 블록 자체를 그리지 않는다.
 */
export default function OccurrenceOpenDelayStrikes({ occurrence: s }: Props) {
	const scheduledMs = s.scheduled_at ? Date.parse(s.scheduled_at) : Number.NaN;
	const inScope =
		s.status !== "draft" && Number.isFinite(scheduledMs) && scheduledMs >= EFFECTIVE_FROM_MS;

	// 조회 결과는 회차 id 와 함께 담는다(OccurrenceParticipants 와 같은 이유 — 이전 회차 목록이 잠깐 보이지 않게).
	const [loaded, setLoaded] = useState<{ id: number; rows: SessionStrike[] | null } | null>(
		null,
	);
	const [target, setTarget] = useState<SessionStrike | null>(null);
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const reload = useCallback(async () => {
		const rows = await fetchSessionStrikes(s.id);
		setLoaded({ id: s.id, rows });
	}, [s.id]);

	useEffect(() => {
		if (!inScope) return;
		let alive = true;
		void fetchSessionStrikes(s.id).then((rows) => {
			if (alive) setLoaded({ id: s.id, rows });
		});
		return () => {
			alive = false;
		};
	}, [s.id, inScope]);

	const rows = loaded?.id === s.id ? loaded.rows : null;
	if (!inScope || !rows || rows.length === 0) return null;

	const sessionDay = Number.isFinite(scheduledMs) ? fmtMdDow(scheduledMs) : null;
	const pending = rows.filter((r) => r.state === "pending");

	const openWaive = (r: SessionStrike) => {
		setTarget(r);
		setNote("");
		setError(null);
	};
	const closeWaive = () => {
		if (busy) return;
		setTarget(null);
	};
	const confirmWaive = async () => {
		if (!target) return;
		setBusy(true);
		setError(null);
		try {
			await waiveOpenDelayStrike(target.id, note.trim() || null);
			await reload();
			setTarget(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<div
				className="bg-[rgba(0,0,0,0.02)] dark:bg-[rgba(255,255,255,0.04)]"
				style={{ borderRadius: 10, padding: "10px 11px" }}
			>
				<div className="flex flex-col gap-0.5">
					<span className="text-strong" style={{ fontSize: 13.5, fontWeight: 700 }}>
						신청 지연 {pending.length > 0 ? `${pending.length}명` : "기록"}
					</span>
					<span className="text-muted" style={{ fontSize: 11.5, fontWeight: 600 }}>
						늦은 취소·노쇼는 일요일 18시 공개 때 1시간 늦게 신청해요
					</span>
				</div>
				<ul className="flex flex-col" style={{ marginTop: 8 }}>
					{rows.map((r) => {
						const active = r.state === "pending" || r.state === "applied";
						return (
							<li
								key={r.id}
								className="flex items-center gap-2"
								style={{ padding: "6px 0" }}
							>
								<div className="flex flex-col min-w-0 flex-1">
									<span
										className={active ? "text-strong" : "text-faint"}
										style={{ fontSize: 13.5, fontWeight: 700 }}
									>
										{r.name || "이름 없음"}
									</span>
									<span
										className={active ? "text-muted" : "text-faint"}
										style={{ fontSize: 11.5, fontWeight: 600 }}
									>
										{eventLabel(r, sessionDay)} · {stateLabel(r)}
									</span>
								</div>
								{r.state === "pending" && (
									<button
										type="button"
										onClick={() => openWaive(r)}
										className="btn-tint-blue flex-shrink-0"
									>
										면제
									</button>
								)}
							</li>
						);
					})}
				</ul>
			</div>

			{target && (
				<ConfirmDialog
					// 회차 시트(z=50) 위에 겹쳐 띄운다.
					zIndex={60}
					title={`${target.name}님 신청 지연을 면제할까요?`}
					confirmLabel="면제"
					busy={busy}
					busyLabel="면제 중…"
					onConfirm={() => void confirmWaive()}
					onCancel={closeWaive}
					onDismiss={closeWaive}
				>
					<div className="flex flex-col gap-3">
						<p className="text-muted" style={{ fontSize: 14, lineHeight: 1.55 }}>
							{fmtMdDow(Date.parse(target.revealAt))} 18시 공개 때 다른 회원과 같이 바로
							신청할 수 있어요. 면제는 화면에서 되돌릴 수 없어요.
						</p>
						<input
							type="text"
							value={note}
							onChange={(e) => setNote(e.target.value)}
							placeholder="사유 (선택)"
							disabled={busy}
							maxLength={100}
							className={inputCls}
							style={inputStyle}
						/>
						{error && (
							<p style={{ fontSize: 13, color: "var(--ios-red)" }}>{error}</p>
						)}
					</div>
				</ConfirmDialog>
			)}
		</>
	);
}
