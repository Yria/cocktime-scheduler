import { ChevronRight, Megaphone } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { NOTICES, pickBannerNotice } from "../../lib/notices/notices";
import { useAuthStore } from "../../store/authStore";

// 레지스트리는 빌드에 고정된 정적 값이라 모듈에서 한 번만 고른다.
const LATEST = pickBannerNotice(NOTICES);

/**
 * 홈 맨 위 공지 배너 — 가장 최신 공지 1건을 늘 띄운다(닫기·읽음 기록 없음). 탭하면 본문(/notices/:id).
 * 다음 공지가 레지스트리에 올라오면 그게 이 자리를 넘겨받는다. 지난 공지는 메뉴 > 공지사항에서 본다.
 *
 * props 없이 혼자 동작한다. 서버 조회는 없다(본문은 빌드에 인라인).
 * 비로그인 화면에는 띄우지 않는다 — 눌러도 공지 화면이 홈으로 되돌려 보낸다.
 */
export default function NoticeBanner() {
	const navigate = useNavigate();
	const authUser = useAuthStore((s) => s.user);

	if (!authUser || !LATEST) return null;
	const notice = LATEST;

	// 한 줄 띠(약 37px) — 홈 맨 위에 늘 있으므로 일정 목록을 밀어내지 않게 얇게. 제목이 넘치면 말줄임.
	return (
		<button
			type="button"
			aria-label={`공지: ${notice.title}`}
			onClick={() => navigate(`/notices/${notice.id}`)}
			className="flex items-center gap-2 w-full text-left active:opacity-70 transition-opacity bg-[rgba(11,132,255,0.07)] dark:bg-[rgba(10,132,255,0.14)] border border-[rgba(11,132,255,0.18)] dark:border-[rgba(64,156,255,0.28)]"
			style={{ borderRadius: 10, padding: "8px 8px 8px 11px", cursor: "pointer" }}
		>
			<Megaphone
				size={15}
				strokeWidth={2.2}
				className="flex-none text-[#0b84ff] dark:text-[#409cff]"
				aria-hidden
			/>
			<span
				className="flex-none text-[#0b84ff] dark:text-[#409cff]"
				style={{ fontSize: 12.5, fontWeight: 800 }}
			>
				공지
			</span>
			<span
				className="text-strong min-w-0 flex-1"
				style={{
					fontSize: 13.5,
					fontWeight: 600,
					lineHeight: 1.4,
					whiteSpace: "nowrap",
					overflow: "hidden",
					textOverflow: "ellipsis",
				}}
			>
				{notice.title}
			</span>
			<ChevronRight size={15} className="text-faint shrink-0" aria-hidden />
		</button>
	);
}
