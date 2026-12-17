import { describe, expect, it } from "vitest";
import {
	findNotice,
	fmtNoticeDate,
	type Notice,
	NOTICES,
	pickBannerNotice,
	sortNoticesNewestFirst,
} from "./notices";

function n(id: string, publishedAt: string): Notice {
	return { id, title: id, summary: "", publishedAt, body: "" };
}

describe("레지스트리", () => {
	it("NOTICES 는 최신순이다", () => {
		for (let i = 1; i < NOTICES.length; i++) {
			expect(NOTICES[i - 1].publishedAt >= NOTICES[i].publishedAt).toBe(true);
		}
	});

	it("id 가 겹치지 않는다(URL 키)", () => {
		expect(new Set(NOTICES.map((x) => x.id)).size).toBe(NOTICES.length);
	});

	it("open-delay 공지가 있고 본문이 ?raw 로 실려 있다", () => {
		// 취소 다이얼로그의 [자세히 보기]가 /notices/open-delay 로 링크한다.
		const notice = findNotice("open-delay");
		expect(notice).toBeDefined();
		expect(notice?.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(notice?.body).toContain("## ");
		expect(notice?.body).toContain("오후 7시");
	});

	it("findNotice — 없는 id·빈 값은 undefined", () => {
		expect(findNotice("no-such-notice")).toBeUndefined();
		expect(findNotice(undefined)).toBeUndefined();
		expect(findNotice("")).toBeUndefined();
	});

	// 공지 본문의 "12월 22일(화)" 같은 날짜·요일 표기가 실제 달력과 맞는지. 연도는 본문에 없으니 게시 연도로
	// 보고, 게시 월보다 앞선 달이면 다음 해로 본다(12월 공지가 1월 날짜를 말하는 경우).
	it("본문·요약의 'M월 D일(요일)' 표기가 실제 요일과 맞는다", () => {
		const re = /(\d{1,2})월 (\d{1,2})일\s*\(([일월화수목금토])\)/g;
		for (const notice of NOTICES) {
			const [py, pm] = notice.publishedAt.split("-").map(Number);
			for (const text of [notice.title, notice.summary, notice.body]) {
				for (const m of text.matchAll(re)) {
					const mo = Number(m[1]);
					const d = Number(m[2]);
					const y = mo < pm ? py + 1 : py;
					const dow = "일월화수목금토"[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
					// 실패 메시지에 어느 공지의 어느 표기인지 남도록 문자열째 비교한다.
					expect(`${notice.id} ${m[0]} → ${m[3]}`).toBe(`${notice.id} ${m[0]} → ${dow}`);
				}
			}
		}
	});
});

describe("sortNoticesNewestFirst", () => {
	it("게시일 내림차순, 같은 날은 입력 순서 유지", () => {
		const out = sortNoticesNewestFirst([
			n("a", "2026-01-01"),
			n("b", "2026-03-01"),
			n("c", "2026-03-01"),
			n("d", "2026-02-01"),
		]);
		expect(out.map((x) => x.id)).toEqual(["b", "c", "d", "a"]);
	});

	it("입력 배열을 바꾸지 않는다", () => {
		const input = [n("a", "2026-01-01"), n("b", "2026-02-01")];
		sortNoticesNewestFirst(input);
		expect(input.map((x) => x.id)).toEqual(["a", "b"]);
	});
});

describe("pickBannerNotice", () => {
	it("가장 최신 공지 1건 — 입력 순서와 무관", () => {
		const list = [n("old", "2026-01-01"), n("new", "2026-03-01"), n("mid", "2026-02-01")];
		expect(pickBannerNotice(list)?.id).toBe("new");
	});

	it("같은 날이면 레지스트리에서 위에 적은 쪽", () => {
		expect(pickBannerNotice([n("a", "2026-03-01"), n("b", "2026-03-01")])?.id).toBe("a");
	});

	it("공지가 없으면 null", () => {
		expect(pickBannerNotice([])).toBeNull();
	});

	it("실제 레지스트리에서는 NOTICES 맨 앞", () => {
		expect(pickBannerNotice(NOTICES)?.id).toBe(NOTICES[0]?.id);
	});
});

describe("fmtNoticeDate", () => {
	it("YYYY-MM-DD → 'YYYY년 M월 D일 (요일)'", () => {
		expect(fmtNoticeDate("2026-12-17")).toBe("2026년 12월 17일 (목)");
		expect(fmtNoticeDate("2026-12-27")).toBe("2026년 12월 27일 (일)");
	});

	it("형식이 어긋나면 원문 그대로", () => {
		expect(fmtNoticeDate("2026/12/17")).toBe("2026/12/17");
	});
});
