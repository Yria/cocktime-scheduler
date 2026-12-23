import { supabase } from "./client";
import {
	parseOpenDelayStatus,
	parseSessionStrikes,
	type OpenDelayStatus,
	type SessionStrike,
} from "../schedule/openDelay";

// 늦은 취소·노쇼 → 일요일 공개 신청 1시간 지연(open delay) 데이터 레이어. 규칙과 권한은 전부 서버
// (마이그레이션 20261217000000_open_delay_strikes.sql, 범위 정정 20261218000000)에 있고 여기서는 상태 RPC 를 감싸기만 한다.
// 상수·경계의 클라 미러와 응답 파싱은 src/lib/schedule/openDelay.ts.

/**
 * 내 지연 상태(open_delay_my_status). 실패하면 null — **콘솔 경고만** 남긴다.
 * 프론트가 DB 마이그레이션보다 먼저 배포되면 이 RPC 가 404 로 떨어지는데, 그때도 앱(특히 신청)은
 * 평소대로 돌아야 한다. 안내가 빠질 뿐 실제로 막는 것은 서버 가드(join_delayed)다.
 */
export async function fetchOpenDelayStatus(): Promise<OpenDelayStatus | null> {
	try {
		const { data, error } = await supabase.rpc("open_delay_my_status");
		if (error || data == null) {
			if (error) console.warn("fetchOpenDelayStatus:", error.message);
			return null;
		}
		return parseOpenDelayStatus(data);
	} catch (e) {
		console.warn("fetchOpenDelayStatus:", e);
		return null;
	}
}

/**
 * 회차 하나의 늦은 취소·노쇼 기록(운영진 전용, open_delay_session_strikes). 실패하면 null — 콘솔 경고만.
 * 프론트가 DB 마이그레이션(20261223000000)보다 먼저 배포되면 404 로 떨어지는데, 그때는 회차 시트에서
 * 이 블록만 빠지고 나머지는 평소대로 보여야 한다.
 */
export async function fetchSessionStrikes(
	sessionId: number,
): Promise<SessionStrike[] | null> {
	try {
		const { data, error } = await supabase.rpc("open_delay_session_strikes", {
			p_session_id: sessionId,
		});
		if (error) {
			console.warn("fetchSessionStrikes:", error.message);
			return null;
		}
		return parseSessionStrikes(data);
	} catch (e) {
		console.warn("fetchSessionStrikes:", e);
		return null;
	}
}

/**
 * 운영진 면제(open_delay_waive). 행을 지우지 않고 면제 시각·면제한 운영진·사유만 남긴다.
 * 실패하면 화면에 보여 줄 문장으로 throw 한다.
 */
export async function waiveOpenDelayStrike(
	strikeId: number,
	note: string | null,
): Promise<void> {
	const { error } = await supabase.rpc("open_delay_waive", {
		p_strike_id: strikeId,
		p_note: note,
	});
	if (!error) return;
	if (error.message.includes("forbidden"))
		throw new Error("운영진만 면제할 수 있어요.");
	if (error.message.includes("strike not found"))
		throw new Error("기록을 찾지 못했어요. 목록을 새로 불러와 주세요.");
	throw new Error(`면제하지 못했어요: ${error.message}`);
}
