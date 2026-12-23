import { createRoot } from "react-dom/client";
import OccurrenceOpenDelayStrikes from "../src/components/schedule/OccurrenceOpenDelayStrikes";
import type { SessionRow } from "../src/lib/supabase/types";
import "../src/index.css";

// 회차 시트의 '신청 지연 기록' 블록만 띄운다. RPC 응답은 스펙이 page.route 로 가로챈다.
const params = new URLSearchParams(location.search);
const occurrence = {
	id: Number(params.get("id") ?? 418),
	status: params.get("status") ?? "closed",
	scheduled_at: params.get("at") ?? "2026-12-21T09:00:00+00:00",
} as SessionRow;

createRoot(document.getElementById("root")!).render(
	<main className="min-h-screen bg-white dark:bg-black p-5" style={{ maxWidth: 480 }}>
		<OccurrenceOpenDelayStrikes occurrence={occurrence} />
		<p data-testid="after">시트의 다음 블록</p>
	</main>,
);
