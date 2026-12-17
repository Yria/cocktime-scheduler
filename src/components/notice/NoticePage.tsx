import { useEffect } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import remarkGfm from "remark-gfm";
import { findNotice, fmtNoticeDate } from "../../lib/notices/notices";
import { useAuthStore } from "../../store/authStore";
import AppScreen from "../common/AppScreen";
import EmptyState from "../shared/EmptyState";

/**
 * 클럽 공지 본문(/notices/:id). 본문은 코드에 든 정적 markdown(lib/notices/notices.ts)이라 조회가 없다.
 * 렌더 방식은 정모 안내(RegularNoticePage)와 같다 — react-markdown + remark-gfm, 표는 가로 스크롤 래퍼.
 * 로그인 회원만 열람(비로그인은 홈으로, RegularNoticePage 와 같은 규칙). 열면 홈 배너에서 내린다(읽음).
 */
export default function NoticePage() {
	const { id } = useParams();
	const navigate = useNavigate();
	const location = useLocation();
	const notice = findNotice(id);

	const authReady = useAuthStore((s) => s.ready);
	const authUser = useAuthStore((s) => s.user);

	// 비로그인 차단
	useEffect(() => {
		if (authReady && !authUser) navigate("/", { replace: true });
	}, [authReady, authUser, navigate]);

	// 앱 안에서 들어왔으면 직전 화면(홈·목록·취소 다이얼로그)으로, 링크로 바로 열었으면(history 첫 항목)
	// 뒤로 갈 곳이 앱 밖이라 공지 목록으로 보낸다.
	const goBack = () => {
		if (location.key !== "default") navigate(-1);
		else navigate("/notices", { replace: true });
	};

	return (
		<AppScreen title="공지사항" onBack={goBack}>
			<style>{CLUB_NOTICE_CSS}</style>
			{!notice ? (
				<div className="app-card flex flex-col gap-3">
					<EmptyState card>공지를 찾을 수 없어요.</EmptyState>
					<button
						type="button"
						onClick={() => navigate("/notices", { replace: true })}
						className="btn-tint-blue self-center"
					>
						공지 목록 보기
					</button>
				</div>
			) : (
				<article className="app-card flex flex-col gap-4">
					<header className="flex flex-col gap-1.5">
						<h1
							className="text-strong"
							style={{
								fontSize: 20,
								fontWeight: 800,
								lineHeight: 1.3,
								letterSpacing: "-0.01em",
								textWrap: "balance",
								// 한글 제목이 '일요|일'처럼 낱말 가운데서 끊기지 않게.
								wordBreak: "keep-all",
							}}
						>
							{notice.title}
						</h1>
						<span className="text-faint" style={{ fontSize: 12.5, fontWeight: 600 }}>
							{fmtNoticeDate(notice.publishedAt)} · 운영진
						</span>
					</header>
					<div className="club-notice-md">
						<Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>
							{notice.body}
						</Markdown>
					</div>
				</article>
			)}
		</AppScreen>
	);
}

// 표는 가로 스크롤 래퍼로 감싸 좁은 모바일 폭에서도 본문이 옆으로 밀리지 않게 한다(RegularNoticePage 와 같음).
const mdComponents: Components = {
	table({ node, ...rest }) {
		void node; // react-markdown 의 node prop 은 DOM <table> 로 넘기지 않는다
		return (
			<div className="cn-tbl">
				<table {...rest} />
			</div>
		);
	},
};

// RegularNoticePage 의 NOTICE_CSS 를 바탕으로 한 공지 전용 사본. 클래스 이름을 따로 둔 이유: 정모 안내는
// 운영진이 매번 쓰는 대진표(숫자 표 위주)라 셀 줄바꿈 금지가 맞지만, 공지 표는 문장이 들어가 줄바꿈이 필요하다.
// 강조 인용(blockquote)은 왼쪽 색 막대 대신 옅은 배경 상자로 둔다(카드·블록 왼쪽 색 스트라이프 금지 규약).
const CLUB_NOTICE_CSS = `
.club-notice-md{font-size:15px;line-height:1.7;color:#243240;word-break:keep-all;overflow-wrap:anywhere;
	--cn-accent:#0b84ff;--cn-line:#e4e9f0;--cn-soft:#f3f6fa;--cn-muted:#6b7785;}
.dark .club-notice-md{color:rgba(235,235,245,0.86);
	--cn-accent:#409cff;--cn-line:rgba(255,255,255,0.12);--cn-soft:rgba(255,255,255,0.045);--cn-muted:rgba(235,235,245,0.5);}
.club-notice-md>:first-child{margin-top:0;}
.club-notice-md h1,.club-notice-md h2,.club-notice-md h3,.club-notice-md h4{font-weight:800;letter-spacing:-0.01em;
	line-height:1.3;margin:24px 0 8px;color:var(--cn-accent);text-wrap:balance;}
.club-notice-md h1{font-size:19px;}
.club-notice-md h2{font-size:16.5px;}
.club-notice-md h3{font-size:15px;}
.club-notice-md h4{font-size:13.5px;}
.club-notice-md p{margin:10px 0;}
.club-notice-md strong{font-weight:700;color:inherit;}
.club-notice-md em{font-style:italic;}
.club-notice-md ul,.club-notice-md ol{margin:8px 0;padding-left:20px;}
.club-notice-md ul{list-style:disc;}
.club-notice-md ol{list-style:decimal;}
.club-notice-md li{margin:4px 0;}
.club-notice-md li::marker{color:var(--cn-muted);}
.club-notice-md a{color:var(--cn-accent);text-decoration:underline;text-underline-offset:2px;}
.club-notice-md hr{border:none;border-top:1px solid var(--cn-line);margin:20px 0;}
.club-notice-md code{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:0.88em;
	background:var(--cn-soft);padding:1px 5px;border-radius:5px;}
.club-notice-md blockquote{margin:12px 0;padding:10px 14px;border-radius:10px;background:var(--cn-soft);color:var(--cn-muted);}
.club-notice-md blockquote>:first-child{margin-top:0;}
.club-notice-md blockquote>:last-child{margin-bottom:0;}
.club-notice-md .cn-tbl{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:12px 0;
	border:1px solid var(--cn-line);border-radius:11px;background:#fff;}
.dark .club-notice-md .cn-tbl{background:rgba(30,30,35,0.5);}
.club-notice-md table{border-collapse:collapse;width:100%;font-size:14px;}
.club-notice-md th,.club-notice-md td{padding:9px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--cn-line);}
.club-notice-md thead th{background:var(--cn-soft);font-weight:700;font-size:12px;color:var(--cn-muted);
	letter-spacing:0.03em;white-space:nowrap;}
.club-notice-md tbody tr:last-child td{border-bottom:none;}
`;
