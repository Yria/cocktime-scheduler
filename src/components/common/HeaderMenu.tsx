import { EllipsisVertical } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ELO } from "../../lib/rating/elo";
import { MATCH_RESULT_ENABLED } from "../../lib/rating/featureFlag";
import { isPlacement, tierLabel, tierOf } from "../../lib/rating/tier";
import { authActions, authDisplayName, useAuthStore } from "../../store/authStore";
import { useRatingStore } from "../../store/ratingStore";
import TierFrame from "../rating/TierFrame";
import PlayerAvatar from "../shared/PlayerAvatar";
import ModalSheet from "./ModalSheet";
import PushSettingsSheet from "./PushSettingsSheet";

// '내 정보'는 모달이 아니라 /me 화면(기록·회비·클럽 회계·정보 수정 통합,
// docs/MATCH_RESULT_ELO_SPEC.md §3.5)으로 간다. 회비도 그 화면의 탭이라 메뉴에 따로 두지 않는다.
export default function HeaderMenu() {
	const navigate = useNavigate();
	const authUser = useAuthStore((s) => s.user);
	const isAdmin = useAuthStore((s) => s.isAdmin);
	const myName = useAuthStore((s) => s.myName);
	const memberId = useAuthStore((s) => s.memberId);
	const myGender = useAuthStore((s) => s.myGender);
	// 점수는 앱 진입 때 Home 이 한 번 읽어 둔다. 여기서 다시 부르지 않는다(메뉴 열 때마다 RPC 금지).
	// 승패 기록이 꺼져 있으면 등급 테두리·배치/등급 문구를 숨긴다(점수가 남아 있어도 그리지 않는다).
	const storedMy = useRatingStore((s) => s.my);
	const my = MATCH_RESULT_ENABLED ? storedMy : null;
	const [open, setOpen] = useState(false);
	const [pushOpen, setPushOpen] = useState(false);

	const close = () => setOpen(false);
	const run = (fn: () => void) => () => {
		close();
		fn();
	};

	const itemClass =
		"w-full text-left px-5 py-3.5 border-t border-[rgba(0,0,0,0.06)] dark:border-[rgba(255,255,255,0.08)]";
	// border는 인라인으로 주지 않는다(인라인이 className의 border-t를 덮어쓰므로).
	// Tailwind preflight가 버튼 테두리를 0으로 두어 className의 border-t만 적용된다.
	const itemStyle: React.CSSProperties = {
		background: "none",
		fontSize: 15,
		fontWeight: 600,
		cursor: "pointer",
	};

	return (
		<>
			<button
				type="button"
				onClick={() => setOpen(true)}
				aria-label="메뉴"
				className="flex items-center justify-center text-muted"
				style={{
					width: 40,
					height: 40,
					background: "none",
					border: "none",
					cursor: "pointer",
				}}
			>
				<EllipsisVertical size={20} strokeWidth={2} />
			</button>

			{open && (
				<ModalSheet position="bottom" onClose={close}>
					{/* 사용자 정보 헤더 — 등급 테두리 아바타. 점수를 못 읽었으면(my=null) 테두리 없이 아바타만:
					    틀린 등급을 보여주느니 없는 편이 낫다. */}
					<div className="px-5 pt-5 pb-3 flex items-center gap-2">
						{memberId &&
							(my ? (
								<TierFrame
									tier={tierOf(my.rating)}
									placement={isPlacement(my.games)}
									size={36}
									decorative
								>
									<PlayerAvatar
										name={myName || authDisplayName(authUser)}
										gender={myGender}
										photoId={memberId}
										size={36}
									/>
								</TierFrame>
							) : (
								<PlayerAvatar
									name={myName || authDisplayName(authUser)}
									gender={myGender}
									photoId={memberId}
									size={36}
								/>
							))}
						<div className="min-w-0">
							<p
								className="text-strong truncate"
								style={{ fontSize: 16, fontWeight: 800 }}
							>
								{myName || authDisplayName(authUser)}
							</p>
							<p style={{ fontSize: 12, fontWeight: 700 }}>
								{my && (
									<span className="text-muted">
										{isPlacement(my.games)
											? `배치 중 ${my.games}/${ELO.PLACEMENT_SHOW_GAMES}`
											: tierLabel(tierOf(my.rating))}
									</span>
								)}
								{my && isAdmin && <span className="text-faint"> · </span>}
								{isAdmin && <span className="text-[#0b84ff]">운영진</span>}
							</p>
						</div>
					</div>

					<button
						type="button"
						onClick={run(() => navigate("/me"))}
						className={`${itemClass} text-strong`}
						style={itemStyle}
					>
						내 정보
					</button>
					<button
						type="button"
						onClick={run(() => setPushOpen(true))}
						className={`${itemClass} text-strong`}
						style={itemStyle}
					>
						알림 설정
					</button>
					{/* 홈 배너는 최신 공지 1건뿐 — 지난 공지는 여기서 찾는다 */}
					<button
						type="button"
						onClick={run(() => navigate("/notices"))}
						className={`${itemClass} text-strong`}
						style={itemStyle}
					>
						공지사항
					</button>
					{isAdmin && (
						<button
							type="button"
							onClick={run(() => navigate("/members"))}
							className={`${itemClass} text-strong`}
							style={itemStyle}
						>
							회원 관리
						</button>
					)}
					{isAdmin && (
						<button
							type="button"
							onClick={run(() => navigate("/dues"))}
							className={`${itemClass} text-strong`}
							style={itemStyle}
						>
							회비 관리
						</button>
					)}
					<button
						type="button"
						onClick={run(() => void authActions.signOut())}
						className={`${itemClass} text-[#ff3b30]`}
						style={itemStyle}
					>
						로그아웃
					</button>
				</ModalSheet>
			)}
			{pushOpen && <PushSettingsSheet onClose={() => setPushOpen(false)} />}
		</>
	);
}
