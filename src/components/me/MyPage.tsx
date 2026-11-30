import "./me.css";
import { useEffect } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { MATCH_RESULT_ENABLED } from "../../lib/rating/featureFlag";
import { isPlacement, tierOf } from "../../lib/rating/tier";
import { authDisplayName, useAuthStore } from "../../store/authStore";
import { duesActions } from "../../store/duesStore";
import { playRecordActions, usePlayRecordStore } from "../../store/playRecordStore";
import { ratingActions, useRatingStore } from "../../store/ratingStore";
import { toast } from "../../store/toastStore";
import { waitPointActions } from "../../store/waitPointStore";
import AppScreen from "../common/AppScreen";
import DuesTab from "./DuesTab";
import MyHero from "./MyHero";
import PlayRecordTab from "./PlayRecordTab";
import ProfileTab from "./ProfileTab";
import RecordTab from "./RecordTab";

/**
 * 내 정보(/me, /me/:tab) — 내 기록 · 내 회비 · 클럽 회계 · 정보 수정을 한 화면에 모았다
 * (docs/MATCH_RESULT_ELO_SPEC.md §3.5). 예전엔 '내 정보'는 모달, '내 회비'는 /my-dues 따로였다.
 *
 * '기록' 탭은 MATCH_RESULT_ENABLED(src/lib/rating/featureFlag.ts)로 갈린다.
 * - false(2026-11-30~): 개인 경기 기록(PlayRecordTab — 참여 일수·연속 참여·잔디). 등급·승패는 읽지도
 *   그리지도 않는다(rating_my_summary 호출 없음, data-tier 없음). 진입할 때 내 참여 기록을 한 번 읽는다.
 * - true: 예전 그대로 승패 기록(RecordTab) + 등급 히어로. 진입할 때 내 점수를 한 번 다시 읽는다
 *   (앱 진입 때 읽은 값이 다른 기기에서 제출한 결과로 낡았을 수 있다).
 *
 * - 셸은 AppScreen(body 자연 스크롤 + sticky 헤더). 고정 높이 앱셸·내부 스크롤을 만들지 않는다(iOS PWA 하단 잘림).
 * - 탭 이동은 replace — 헤더 뒤로가기·브라우저 뒤로가기가 탭을 거슬러 돌지 않고 바로 홈으로 간다.
 */

const TABS = [
	{ key: "record", label: "기록" },
	{ key: "dues", label: "회비" },
	{ key: "ledger", label: "클럽 회계" },
	{ key: "profile", label: "정보 수정" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
const isTab = (v: string | undefined): v is TabKey =>
	TABS.some((t) => t.key === v);

export default function MyPage() {
	const navigate = useNavigate();
	const { tab: tabParam } = useParams<{ tab: string }>();
	const ready = useAuthStore((s) => s.ready && s.memberLoaded);
	const memberId = useAuthStore((s) => s.memberId);
	const user = useAuthStore((s) => s.user);
	const myName = useAuthStore((s) => s.myName);
	const myGender = useAuthStore((s) => s.myGender);
	const my = useRatingStore((s) => s.my);
	const myLoading = useRatingStore((s) => s.myLoading);

	useEffect(() => {
		if (!memberId) return;
		if (MATCH_RESULT_ENABLED) void ratingActions.loadMy();
		else void playRecordActions.load();
	}, [memberId]);

	if (!ready) return null;
	if (!memberId) return <Navigate to="/" replace />;
	// 모르는 탭 주소(오타·옛 링크)는 기본 탭으로 정리한다.
	if (tabParam !== undefined && !isTab(tabParam)) return <Navigate to="/me" replace />;
	const tab: TabKey = tabParam ?? "record";

	const refresh = (): Promise<unknown> => {
		if (!MATCH_RESULT_ENABLED) {
			switch (tab) {
				case "record":
					// load() 는 실패해도 reject 하지 않는다. 이미 보이는 기록이 있으면 화면은 그대로라
					// 새로고침이 실패한 걸 알 수 없으므로 토스트로 알린다.
					return playRecordActions.load().then(() => {
						const s = usePlayRecordStore.getState();
						if (s.error && s.data)
							toast("기록을 새로 불러오지 못했어요", { variant: "error" });
					});
				case "dues":
				case "ledger":
					return duesActions.load();
				case "profile":
					return waitPointActions.loadLedger(true);
			}
		}
		switch (tab) {
			case "record":
				return Promise.all([ratingActions.loadMy(), ratingActions.loadHistory()]);
			case "dues":
			case "ledger":
				return Promise.all([ratingActions.loadMy(), duesActions.load()]);
			case "profile":
				return Promise.all([ratingActions.loadMy(), waitPointActions.loadLedger(true)]);
		}
	};

	const name = myName || authDisplayName(user);

	return (
		<AppScreen
			title="내 정보"
			onBack={() => navigate("/")}
			onRefresh={() => refresh().then(() => {})}
		>
			<div
				className="app-card me-page"
				data-tier={MATCH_RESULT_ENABLED && my && !isPlacement(my.games) ? tierOf(my.rating) : undefined}
			>
				<MyHero
					name={name}
					gender={myGender}
					memberId={memberId}
					my={my}
					myLoading={myLoading}
				/>

				<nav className="me-tabs" aria-label="내 정보 메뉴">
					{TABS.map((t) => (
						<button
							key={t.key}
							type="button"
							aria-current={tab === t.key ? "page" : undefined}
							onClick={() =>
								navigate(t.key === "record" ? "/me" : `/me/${t.key}`, {
									replace: true,
								})
							}
						>
							{t.label}
						</button>
					))}
				</nav>

				{tab === "record" && (MATCH_RESULT_ENABLED ? <RecordTab /> : <PlayRecordTab />)}
				{/* 회비·클럽 회계는 한 자리(같은 인스턴스)에 둔다 — 탭을 오가도 각 탭에서 넘겨 본 달이 유지된다 */}
				{(tab === "dues" || tab === "ledger") && (
					<DuesTab page={tab === "ledger" ? "ledger" : "mine"} />
				)}
				{tab === "profile" && <ProfileTab />}
			</div>
		</AppScreen>
	);
}
