import { expect, test, type Page } from "@playwright/test";

// 일정 관리 회차 시트의 '신청 지연 기록'(OccurrenceOpenDelayStrikes) — 서버가 정한 상태를 그대로 그리고,
// 반영 예정 행만 [면제] → 확인 → open_delay_waive → 다시 조회한다.
type Row = Record<string, unknown>;
const base = {
	reveal_at: "2026-12-27T18:00:00+09:00",
	until: "2026-12-27T19:00:00+09:00",
	waived_at: null,
	waived_by: null,
	waive_note: null,
};
const seed = (): Row[] => [
	{ ...base, id: 1, member_id: "m1", name: "가회원", kind: "late_cancel", event_at: "2026-12-21T18:06:02+09:00", state: "joined" },
	{ ...base, id: 2, member_id: "m2", name: "나회원", kind: "late_cancel", event_at: "2026-12-21T18:11:36+09:00", state: "pending" },
	{ ...base, id: 3, member_id: "m3", name: "다회원", kind: "no_show", event_at: "2026-12-21T18:00:00+09:00", state: "pending" },
	{ ...base, id: 4, member_id: "m4", name: "라회원", kind: "no_show", event_at: "2026-12-21T18:00:00+09:00", state: "waived", waived_at: "2026-12-22T10:00:00+09:00", waived_by: "운영", waive_note: "현장 확인" },
];

async function mock(page: Page, rows: Row[] | null) {
	const waived: Array<{ p_strike_id: number; p_note: string | null }> = [];
	let fetches = 0;
	await page.route("https://**/*", (route) => route.abort());
	await page.route("**/rest/v1/rpc/open_delay_session_strikes", (route) => {
		fetches++;
		if (rows == null) return route.fulfill({ status: 404, json: { message: "function not found" } });
		return route.fulfill({ json: rows });
	});
	await page.route("**/rest/v1/rpc/open_delay_waive", async (route) => {
		const body = route.request().postDataJSON() as { p_strike_id: number; p_note: string | null };
		waived.push(body);
		const row = rows?.find((r) => r.id === body.p_strike_id);
		if (row) Object.assign(row, { state: "waived", waived_at: "2026-12-23T13:30:00+09:00", waived_by: "운영", waive_note: body.p_note });
		return route.fulfill({ status: 204, body: "" });
	});
	return { waived, fetches: () => fetches };
}

for (const width of [390, 1024]) {
	test(`상태별로 그리고 반영 예정만 면제할 수 있다 (${width}px)`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const api = await mock(page, seed());
		await page.goto("/e2e/open-delay-strikes.html");

		await expect(page.getByText("신청 지연 2명")).toBeVisible();
		await expect(page.getByText("늦은 취소 18:11 · 12/27(일) 19:00부터 신청")).toBeVisible();
		await expect(page.getByText("늦은 취소 18:06 · 와서 참여해 자동 제외")).toBeVisible();
		await expect(page.getByText("노쇼 · 면제됨 · 운영 · 현장 확인")).toBeVisible();
		await expect(page.getByRole("button", { name: "면제" })).toHaveCount(2);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.screenshot({ path: `test-results/open-delay-strikes-list-${width}.png`, fullPage: true });

		// 취소하면 아무 요청도 안 간다
		await page.getByRole("button", { name: "면제" }).first().click();
		await expect(page.getByRole("heading", { name: "나회원님 신청 지연을 면제할까요?" })).toBeVisible();
		await page.getByRole("button", { name: "취소", exact: true }).click();
		await expect(page.getByRole("heading", { name: /면제할까요/ })).toHaveCount(0);
		expect(api.waived).toEqual([]);

		// 사유와 함께 면제 → 다시 조회해 면제됨으로 바뀐다
		await page.getByRole("button", { name: "면제" }).first().click();
		await page.getByPlaceholder("사유 (선택)").fill("운영진 판단");
		await page.screenshot({ path: `test-results/open-delay-strikes-dialog-${width}.png` });
		await page.getByRole("button", { name: "면제", exact: true }).last().click();
		await expect(page.getByRole("heading", { name: /면제할까요/ })).toHaveCount(0);
		expect(api.waived).toEqual([{ p_strike_id: 2, p_note: "운영진 판단" }]);
		await expect(page.getByText("신청 지연 1명")).toBeVisible();
		await expect(page.getByText("늦은 취소 18:11 · 면제됨 · 운영 · 운영진 판단")).toBeVisible();
		await expect(page.getByRole("button", { name: "면제" })).toHaveCount(1);
		expect(api.fetches()).toBe(2);
	});
}

test("기록이 없거나 RPC 가 없으면(DB 배포 전) 블록을 그리지 않는다", async ({ page }) => {
	await mock(page, []);
	await page.goto("/e2e/open-delay-strikes.html");
	await expect(page.getByTestId("after")).toBeVisible();
	await expect(page.getByText(/신청 지연/)).toHaveCount(0);

	await page.unrouteAll();
	await mock(page, null);
	await page.goto("/e2e/open-delay-strikes.html");
	await expect(page.getByTestId("after")).toBeVisible();
	await expect(page.getByText(/신청 지연/)).toHaveCount(0);
});

test("시행일 전 회차·미노출 회차는 묻지도 않는다", async ({ page }) => {
	const api = await mock(page, seed());
	await page.goto("/e2e/open-delay-strikes.html?at=2026-12-18T09:00:00%2B00:00");
	await expect(page.getByTestId("after")).toBeVisible();
	await page.goto("/e2e/open-delay-strikes.html?status=draft");
	await expect(page.getByTestId("after")).toBeVisible();
	await page.waitForTimeout(300);
	expect(api.fetches()).toBe(0);
	await expect(page.getByText(/신청 지연/)).toHaveCount(0);
});
