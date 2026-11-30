import type { PlayDay, PlayRecordData } from "../stats/playRecord";
import { supabase } from "./client";

// 개인 경기 기록(내 정보 '기록' 탭) — my_play_record RPC(마이그레이션 20261201000000).
// 날짜별 경기 수만 받는다. 승패·등급·파트너·게임 종류는 서버도 돌려주지 않는다.

/** 실패 시 throw(스토어가 '다시 불러오기' 상태로 바꾼다). 함수가 아직 배포 전이면 404 로 여기서 던진다. */
export async function fetchMyPlayRecord(): Promise<PlayRecordData> {
	const { data, error } = await supabase.rpc("my_play_record");
	if (error) {
		console.error("fetchMyPlayRecord:", error);
		throw error;
	}
	const raw = typeof data === "string" ? JSON.parse(data) : data;
	if (!raw || typeof raw !== "object" || !Array.isArray(raw.days)) {
		throw new Error("my_play_record: unexpected response");
	}
	const days: PlayDay[] = [];
	for (const r of raw.days as unknown[]) {
		const o = r as { d?: unknown; g?: unknown };
		if (typeof o?.d === "string" && Number.isFinite(Number(o.g))) {
			days.push({ d: o.d, g: Number(o.g) });
		}
	}
	return {
		days,
		clubFirstDay:
			typeof raw.clubFirstDay === "string" ? raw.clubFirstDay : null,
	};
}
