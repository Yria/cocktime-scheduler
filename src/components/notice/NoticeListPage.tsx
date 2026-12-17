import { ChevronRight } from "lucide-react";
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { fmtNoticeDate, NOTICES } from "../../lib/notices/notices";
import { useAuthStore } from "../../store/authStore";
import AppScreen from "../common/AppScreen";
import EmptyState from "../shared/EmptyState";

/**
 * 클럽 공지 목록(/notices) — 최신순. 홈 배너는 최신 1건뿐이라 지난 공지는 메뉴 > 공지사항에서 찾는다.
 * 로그인 회원만 열람(비로그인은 홈으로).
 */
export default function NoticeListPage() {
	const navigate = useNavigate();
	const location = useLocation();
	const authReady = useAuthStore((s) => s.ready);
	const authUser = useAuthStore((s) => s.user);

	// 비로그인 차단
	useEffect(() => {
		if (authReady && !authUser) navigate("/", { replace: true });
	}, [authReady, authUser, navigate]);

	// 앱 안에서 왔으면 직전 화면으로, 링크로 바로 열었으면 뒤로 갈 곳이 앱 밖이라 홈으로.
	const goBack = () => {
		if (location.key !== "default") navigate(-1);
		else navigate("/", { replace: true });
	};

	return (
		<AppScreen title="공지사항" onBack={goBack}>
			<div className="app-card">
				{NOTICES.length === 0 ? (
					<EmptyState style={{ fontSize: 14, padding: "32px 0" }}>
						아직 공지가 없어요.
					</EmptyState>
				) : (
					<ul className="flex flex-col gap-2.5">
						{NOTICES.map((n) => (
							<li key={n.id}>
								<button
									type="button"
									onClick={() => navigate(`/notices/${n.id}`)}
									className="w-full text-left flex items-center gap-3 bg-white dark:bg-[rgba(30,30,35,0.8)] border border-[rgba(0,0,0,0.06)] dark:border-[rgba(255,255,255,0.1)]"
									style={{ borderRadius: 12, padding: "14px 12px 14px 16px", cursor: "pointer" }}
								>
									<span className="flex flex-col gap-1 min-w-0 flex-1">
										<span className="text-faint" style={{ fontSize: 12, fontWeight: 600 }}>
											{fmtNoticeDate(n.publishedAt)}
										</span>
										<span
											className="text-strong"
											style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.35 }}
										>
											{n.title}
										</span>
										<span
											className="text-muted"
											style={{ fontSize: 13, lineHeight: 1.5, wordBreak: "keep-all" }}
										>
											{n.summary}
										</span>
									</span>
									<ChevronRight size={18} className="text-faint flex-none" aria-hidden />
								</button>
							</li>
						))}
					</ul>
				)}
			</div>
		</AppScreen>
	);
}
