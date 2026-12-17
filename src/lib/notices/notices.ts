/**
 * 클럽 공지 — 코드 안에 두는 정적 레지스트리.
 *
 * 왜 DB 테이블이 아니라 코드인가: 공지는 운영 규칙이 바뀔 때만 드물게 나오고, 그 규칙(서버 함수)과
 * **같은 커밋으로** 배포돼야 화면 문구와 실제 규칙이 어긋나지 않는다. 테이블·RLS·편집 화면을 새로 만들
 * 만큼 자주 쓰지도 않는다. 본문은 src/content/notices/*.md 를 Vite `?raw` 로 문자열 그대로 가져와
 * 빌드에 인라인한다(런타임 조회 0 — 일요일 18시 공개 때 서버에 요청을 하나도 보태지 않는다).
 *
 * 새 공지는 REGISTRY **맨 위에** 추가한다. 같은 날 두 건이면 위에 적은 쪽이 먼저 보인다(안정 정렬).
 */
import openDelayBody from "../../content/notices/open-delay.md?raw";

export interface Notice {
	/** URL 조각(/notices/:id). 한 번 내보낸 id 는 바꾸지 않는다(취소 다이얼로그 등 링크가 깨진다). */
	id: string;
	title: string;
	/** 목록·홈 배너에 보이는 한두 줄 요약. */
	summary: string;
	/** 게시일 YYYY-MM-DD (KST 날짜). */
	publishedAt: string;
	/** 본문 markdown(react-markdown + remark-gfm 으로 렌더). */
	body: string;
}

const REGISTRY: readonly Notice[] = [
	{
		// 늦은 취소·노쇼 → 일요일 공개 신청 1시간 지연(20261217000000_open_delay_strikes).
		// 취소 다이얼로그의 [자세히 보기]가 이 id 로 링크한다 — 바꾸면 그쪽도 함께.
		id: "open-delay",
		title: "늦은 취소·노쇼 시 일요일 신청이 1시간 늦어져요",
		summary:
			"대관비 없는 회차(지금은 평일 저녁)를 시작 1시간 전부터 취소하거나 노쇼하면, 다음 일요일 일정 공개 때 대관비 없는 회차 신청이 오후 7시부터 열려요.",
		publishedAt: "2026-12-17",
		body: openDelayBody,
	},
];

/** 최신순(게시일 내림차순). 같은 날이면 입력 순서를 지킨다(Array.prototype.sort 는 안정 정렬). */
export function sortNoticesNewestFirst(list: readonly Notice[]): Notice[] {
	return [...list].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

/** 전체 공지, 최신순. */
export const NOTICES: readonly Notice[] = sortNoticesNewestFirst(REGISTRY);

export function findNotice(id: string | null | undefined): Notice | undefined {
	if (!id) return undefined;
	return NOTICES.find((n) => n.id === id);
}

/** "2026-12-17" → "2026년 12월 17일 (목)". 형식이 어긋나면 원문 그대로(화면이 깨지느니 날것이 낫다). */
export function fmtNoticeDate(ymd: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
	if (!m) return ymd;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	// 날짜만 다루므로 UTC 로 요일을 구한다 — 기기 시간대에 따라 하루 밀리지 않게.
	const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
	return `${y}년 ${mo}월 ${d}일 (${"일월화수목금토"[dow]})`;
}

/**
 * 홈 맨 위 배너에 띄울 공지 — 가장 최신 1건. 없으면 null.
 * 닫기·읽음 기록이 없다: 최신 공지는 다음 공지가 올라올 때까지 늘 보인다(운영 결정 2026-12-17).
 */
export function pickBannerNotice(notices: readonly Notice[]): Notice | null {
	return sortNoticesNewestFirst(notices)[0] ?? null;
}
