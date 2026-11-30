import { create } from "zustand";
import type { PlayRecordData } from "../lib/stats/playRecord";
import { fetchMyPlayRecord } from "../lib/supabase/playRecord";
import { useAuthStore } from "./authStore";

// 개인 경기 기록 스토어(내 정보 '기록' 탭). ratingStore·waitPointStore 와 같은 결: 갱신은
// 내 정보(/me) 진입 1회 + 당겨서 새로고침 때뿐이다. 폴링·구독 금지(무료 플랜 호출 폭주 이력).
// 경기 수는 회차가 끝나야 늘어나므로 실시간성이 필요 없다.

interface PlayRecordState {
	/** null = 아직 안 불러왔거나 조회 실패 */
	data: PlayRecordData | null;
	loading: boolean;
	loaded: boolean;
	error: string | null;
	load: () => Promise<void>;
	reset: () => void;
}

const INITIAL = {
	data: null,
	loading: false,
	loaded: false,
	error: null,
};

export const usePlayRecordStore = create<PlayRecordState>((set, get) => ({
	...INITIAL,

	async load() {
		if (get().loading) return;
		const memberId = useAuthStore.getState().memberId;
		set({ loading: true, error: null });
		try {
			const data = await fetchMyPlayRecord();
			// 응답을 기다리는 사이 회원이 바뀌었으면(로그아웃·전환) 이전 사람 기록을 넣지 않는다.
			if (useAuthStore.getState().memberId !== memberId) return;
			set({ data, loading: false, loaded: true });
		} catch (e) {
			if (useAuthStore.getState().memberId !== memberId) return;
			set({
				loading: false,
				loaded: true,
				error:
					e instanceof Error
						? e.message
						: String((e as { message?: string })?.message ?? e),
			});
		}
	},

	reset() {
		set({ ...INITIAL });
	},
}));

/** waitPointActions 관례로 부르는 호출부용 별칭 */
export const playRecordActions = {
	load: () => usePlayRecordStore.getState().load(),
	reset: () => usePlayRecordStore.getState().reset(),
};

// 회원이 바뀌거나 로그아웃하면 즉시 비운다(ratingStore 와 같은 결).
useAuthStore.subscribe((next, previous) => {
	if (next.memberId !== previous.memberId)
		usePlayRecordStore.getState().reset();
});
