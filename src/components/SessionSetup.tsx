import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
	fetchSessionSettingsForConflictCheck,
	type ServerSessionSettings,
} from "../lib/supabase";
import { diffConcurrentChanges, diffSessionSettings } from "../lib/session/conflict";
import type { Player, SessionSettings } from "../types";
import { EditModal } from "./setup/EditModal";
import { GuestModal } from "./setup/GuestModal";
import { PlayerConflictDialog } from "./setup/PlayerConflictDialog";
import { SessionConflictDialog } from "./setup/SessionConflictDialog";

interface Props {
	onStart: (selected: Player[], settings: SessionSettings) => void | Promise<void>;
}

import { appActions, useAppStore } from "../store/appStore";
import { useAuthStore } from "../store/authStore";
import { useSetupPlayers } from "../hooks/useSetupPlayers";
import { useGuestManager } from "../hooks/useGuestManager";
import { usePlayerEditor } from "../hooks/usePlayerEditor";
import { CourtCountSelector } from "./setup/CourtCountSelector";
import { CockCheckToggle } from "./setup/CockCheckToggle";
import {
	PlayerSelectionList,
} from "./setup/PlayerSelectionList";
import { SingleWomanSelector } from "./setup/SingleWomanSelector";
import AppHeader from "./common/AppHeader";
import Spinner from "./shared/Spinner";

export default function SessionSetup({ onStart }: Props) {
	const navigate = useNavigate();
	const guests = useAppStore((s) => s.setupGuests);

	const [courtCount, setCourtCount] = useState(2);
	const [singleWomanIds, setSingleWomanIds] = useState<Set<string>>(new Set());
	const [cockCheck, setCockCheck] = useState(true); // 콕 체크 디폴트 on

	// 업데이트 모드 기준값 — 화면을 연 시점의 서버 설정. 폼을 이 값으로 채우고, 저장 직전 서버값이 이것과
	// 달라졌을 때만(=열어 둔 사이 다른 기기가 바꿈) 충돌로 본다. sessionMeta 는 이 기기가 마지막으로 저장/로드한
	// 값이라 다른 기기의 변경을 모른다 — 그걸로 채우면 옛 코트 수·콕 체크·혼복 싱글로 되돌려 저장하게 된다.
	const activeSessionId = useAppStore((s) => s.sessionMeta?.sessionId ?? null);
	const [baseline, setBaseline] = useState<ServerSessionSettings | null>(null);
	const [baselineError, setBaselineError] = useState(false);
	const [baselineAttempt, setBaselineAttempt] = useState(0);
	useEffect(() => {
		if (activeSessionId == null) return;
		let cancelled = false;
		// 회원 성별·등급도 세션 로드 시점 사본이라 다른 기기의 수정을 모른다 — 저장 시 session_players 를 옛 값으로
		// 되돌리지 않게 회원 명단을 함께 새로 받는다(실패해도 기존 명단으로 진행).
		Promise.all([
			fetchSessionSettingsForConflictCheck(activeSessionId),
			appActions.fetchPlayers().catch(() => undefined),
		])
			.then(([server]) => {
				if (cancelled) return;
				if (!server) { setBaselineError(true); return; }
				// 게스트는 서버 세션 선수 값이 권위 — 다른 기기가 추가한 게스트는 합치고(안 그러면 선택에서 빠져 저장 시
				// 삭제된다), 이미 아는 게스트도 성별·등급·이름을 서버값으로 갱신한다(옛 값 덮어쓰기 방지).
				const memberIds = new Set(useAppStore.getState().allPlayers.map((p) => p.id));
				const serverGuests: Player[] = server.playerNames
					.filter((p) => !memberIds.has(p.playerId))
					.map((p) => ({ id: p.playerId, name: p.name, gender: p.gender, skills: p.skills }));
				if (serverGuests.length > 0) {
					const byId = new Map(serverGuests.map((g) => [g.id, g]));
					appActions.setSetupGuests((prev) => [
						...prev.map((g) => byId.get(g.id) ?? g),
						...serverGuests.filter((g) => !prev.some((p) => p.id === g.id)),
					]);
				}
				setBaseline(server);
			})
			.catch(() => { if (!cancelled) setBaselineError(true); });
		return () => { cancelled = true; };
	}, [activeSessionId, baselineAttempt]);

	const {
		allPlayers,
		isUpdating,
		nonRemovablePlayerIds,
		selected,
		setSelected,
		search,
		setSearch,
		genderFilter,
		setGenderFilter,
		filtered,
		filteredGuests,
		selectedCount,
		togglePlayer,
		toggleAll,
		sessionMeta,
	} = useSetupPlayers(guests, baseline?.playerIds ?? null);

	// 진행 중인 세션이 있으면 보드로, 없으면 홈으로 복귀 (보드 ↔ 세션 설정 왕복)
	const handleBack = () => navigate(sessionMeta ? "/session" : "/");

	// 운영진 전용 — 세션 생성/편성은 운영진만. 회원정보 로드 완료(memberLoaded) 후에만 판정(새로고침 조기 리다이렉트 방지).
	const ready = useAuthStore((s) => s.ready);
	const memberLoaded = useAuthStore((s) => s.memberLoaded);
	const isAdmin = useAuthStore((s) => s.isAdmin);
	useEffect(() => {
		if (ready && memberLoaded && !isAdmin) navigate("/", { replace: true });
	}, [ready, memberLoaded, isAdmin, navigate]);

	// 초기 코트수/혼복싱글 복원 (세션 업데이트 모드)
	const [initialized, setInitialized] = useState(false);
	if (!initialized && sessionMeta && allPlayers.length > 0 && baseline) {
		setCourtCount(baseline.courtCount);
		setSingleWomanIds(new Set(baseline.singleWomanIds));
		setCockCheck(baseline.cockCheckEnabled);
		setInitialized(true);
	}

	const {
		showGuestModal,
		setShowGuestModal,
		guestName,
		setGuestName,
		guestGender,
		setGuestGender,
		guestSkills,
		setGuestSkills,
		openGuestModal,
		addGuest,
		removeGuest,
	} = useGuestManager(setSelected, setSingleWomanIds);

	const {
		editingPlayer,
		setEditingPlayer,
		editGender,
		setEditGender,
		editSkills,
		setEditSkills,
		editSaving,
		editError,
		openEdit,
		handleSave,
		playerConflict,
		resolvePlayerConflict,
		cancelPlayerConflict,
	} = usePlayerEditor(sessionMeta);

	// ── 세션 설정 충돌 감지 ────────────────────────────────
	const [sessionConflict, setSessionConflict] =
		useState<ServerSessionSettings | null>(null);
	const [sessionConflictLocalSnapshot, setSessionConflictLocalSnapshot] =
		useState<{
			courtCount: number;
			playerIds: string[];
			singleWomanIds: string[];
			cockCheckEnabled: boolean;
		} | null>(null);
	const [sessionConflictBaseline, setSessionConflictBaseline] =
		useState<ServerSessionSettings | null>(null);
	const pendingStartRef = useRef<{
		selectedPlayers: Player[];
		settings: SessionSettings;
	} | null>(null);
	// 더블 서브밋 가드: 시작/업데이트 in-flight 동안 재진입 차단(동시 startSession 으로 쌍둥이 active 세션 생성 방지).
	const [submitting, setSubmitting] = useState(false);
	const [saveError, setSaveError] = useState("");

	// 실제 시작/업데이트 실행 — 동시 호출 차단 + 완료까지 버튼 비활성.
	async function runStart(selectedPlayers: Player[], settings: SessionSettings) {
		if (submitting) return;
		setSubmitting(true);
		setSaveError("");
		try {
			await onStart(selectedPlayers, settings);
		} catch (error) {
			setSaveError(error instanceof Error ? error.message : "세션 설정을 저장하지 못했습니다.");
		} finally {
			setSubmitting(false);
		}
	}

	function toggleSingleWoman(id: string) {
		setSingleWomanIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}

	const selectedFemales = allPlayers.filter(
		(p) => p.gender === "F" && selected.has(p.id),
	);

	// 업데이트 모드에서 서버 기준값으로 폼을 채우기 전엔 저장 불가 — 기본값(코트 2 등)으로 덮어쓰는 것 방지.
	const formReady = !isUpdating || initialized;

	async function handleStart() {
		if (submitting || !formReady) return;
		const selectedPlayers = allPlayers.filter((p) => selected.has(p.id));

		const validSingleWomanIds = selectedPlayers
			.filter((p) => p.gender === "F" && singleWomanIds.has(p.id))
			.map((p) => p.id);
		const settings: SessionSettings = {
			courtCount,
			singleWomanIds: validSingleWomanIds,
			cockCheckEnabled: cockCheck,
		};

		if (isUpdating && sessionMeta) {
			const serverState = await fetchSessionSettingsForConflictCheck(
				sessionMeta.sessionId,
			);
			if (serverState) {
				const localSnapshot = {
					courtCount: settings.courtCount,
					playerIds: selectedPlayers.map((p) => p.id),
					singleWomanIds: settings.singleWomanIds,
					cockCheckEnabled: settings.cockCheckEnabled,
				};
				// 3-way: 내가 연 시점(baseline) 이후 다른 기기가 바꿨고, 내 저장값이 그것과도 다른 항목만 충돌.
				const conflict = baseline
					? diffConcurrentChanges(baseline, localSnapshot, serverState).any
					: true;
				if (conflict) {
					setSessionConflictBaseline(baseline);
					setSessionConflict(serverState);
					setSessionConflictLocalSnapshot(localSnapshot);
					pendingStartRef.current = { selectedPlayers, settings };
					return;
				}
			}
		}

		await runStart(selectedPlayers, settings);
	}

	if (!ready || !memberLoaded) return <Spinner size={18} />;
	if (!isAdmin) return null;

	return (
		<div
			className="app-shell-minh bg-[#fafbff] dark:bg-[#0f172a]"
			style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
		>
			<AppHeader
				title="세션 설정"
				onBack={handleBack}
				right={
					// 세션 진행 중엔 뒤로가기가 보드로 복귀하므로, 홈으로 빠져나갈 경로를 따로 둔다(세션은 종료하지 않고 유지).
					sessionMeta ? (
						<button
							type="button"
							onClick={() => navigate("/")}
							style={{
								fontSize: 14,
								fontWeight: 600,
								color: "#0b84ff",
								background: "none",
								border: "none",
								padding: "6px 0 6px 8px",
								cursor: "pointer",
							}}
						>
							나가기
						</button>
					) : undefined
				}
			/>

			<div style={{ padding: "16px 16px 0" }}>
				<CourtCountSelector
					courtCount={courtCount}

					onChange={setCourtCount}
				/>

				<CockCheckToggle enabled={cockCheck} onChange={setCockCheck} />

				<SingleWomanSelector
					selectedFemales={selectedFemales}
					singleWomanIds={singleWomanIds}
					onToggle={toggleSingleWoman}
				/>

				<PlayerSelectionList
					allPlayersLength={allPlayers.length}
					selectedCount={selectedCount}
					guestCount={guests.length}
					search={search}
					setSearch={setSearch}
					genderFilter={genderFilter}
					setGenderFilter={setGenderFilter}
					filtered={filtered}
					filteredGuests={filteredGuests}
					selected={selected}
					nonRemovablePlayerIds={nonRemovablePlayerIds}
					toggleAll={toggleAll}
					openGuestModal={openGuestModal}
					togglePlayer={togglePlayer}
					openEdit={openEdit}
					removeGuest={removeGuest}
				/>
				{/* 하단 floating 바 높이 스페이서 */}
				<div style={{ height: "72px" }} />
			</div>

			{/* Bottom CTA */}
			<div
				style={{
					position: "fixed",
					bottom: 0,
					// iPhone Duo 옆 상태바 막대(좌/우 inset)를 피해 안전영역 안에서 중앙 정렬.
					left: "calc(50% + (env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)) / 2)",
					transform: "translateX(-50%)",
					width: "min(var(--glass-bar-width), calc(100vw - 32px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)))",
					padding: "10px 16px",
					background: "var(--lq-floating-bg)",
					backdropFilter: "blur(20px) saturate(180%)",
					WebkitBackdropFilter: "blur(20px) saturate(180%)",
					border: "1px solid var(--lq-floating-border)",
					borderRadius: 20,
					boxShadow: "var(--lq-floating-shadow)",
					zIndex: 50,
				}}
			>
				{isUpdating && baselineError && (
					<p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-300">
						현재 세션 설정을 불러오지 못했습니다.{" "}
						<button type="button" className="underline" onClick={() => { setBaselineError(false); setBaselineAttempt((n) => n + 1); }}>
							다시 시도
						</button>
					</p>
				)}
				{saveError && (
					<p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-300">
						{saveError}
					</p>
				)}
				<button
					type="button"
					onClick={handleStart}
					disabled={selectedCount < 4 || submitting || !formReady}
					className="btn-solid-blue p-4 text-[17px]"
				>
					{submitting
						? isUpdating
							? "업데이트 중…"
							: "시작 중…"
						: isUpdating
							? "세션 업데이트"
							: "세션 시작"}{" "}
					({selectedCount}명)
				</button>
			</div>

			{showGuestModal && (
				<GuestModal
					guestName={guestName}
					guestGender={guestGender}
					guestSkills={guestSkills}
					onClose={() => setShowGuestModal(false)}
					onAdd={addGuest}
					onChangeName={setGuestName}
					onChangeGender={setGuestGender}
					onChangeGrade={(grade) => setGuestSkills({ grade })}
				/>
			)}

			{editingPlayer && (
				<EditModal
					player={editingPlayer}
					editGender={editGender}
					editSkills={editSkills}
					editSaving={editSaving}
					editError={editError}
					onClose={() => setEditingPlayer(null)}
					onSave={handleSave}
					onChangeGender={setEditGender}
					onChangeGrade={(grade) => setEditSkills({ grade })}
				/>
			)}

			{/* 세션 설정 충돌 다이얼로그 */}
			{sessionConflict && sessionConflictLocalSnapshot && (
				<SessionConflictDialog
					serverSettings={sessionConflict}
					baselineSettings={sessionConflictBaseline}
					localCourtCount={sessionConflictLocalSnapshot.courtCount}
					localPlayerIds={sessionConflictLocalSnapshot.playerIds}
					localSingleWomanIds={sessionConflictLocalSnapshot.singleWomanIds}
					localCockCheckEnabled={sessionConflictLocalSnapshot.cockCheckEnabled}
					allPlayers={allPlayers}
					onForceOverwrite={() => {
						// 확인한 서버 상태가 새 기준 — 저장이 실패해 다시 시도해도 같은 충돌이 반복되지 않게.
						setBaseline(sessionConflict);
						setSessionConflict(null);
						setSessionConflictLocalSnapshot(null);
						if (pendingStartRef.current) {
							const { selectedPlayers, settings } = pendingStartRef.current;
							pendingStartRef.current = null;
							void runStart(selectedPlayers, settings);
						}
					}}
					onCancel={() => {
						// 취소 = 다른 기기가 바꾼 항목은 서버값을 받아들인다. 폼을 그대로 두고 기준만 옮기면 다시 저장할 때
						// 충돌 없이 그 변경을 덮어쓰게 되므로, 충돌 항목만 서버값으로 폼을 맞춘다(나머지 내 편집은 유지).
						const local = sessionConflictLocalSnapshot;
						const diff = sessionConflictBaseline
							? diffConcurrentChanges(sessionConflictBaseline, local, sessionConflict)
							: diffSessionSettings(local, sessionConflict);
						if (diff.courtChanged) setCourtCount(sessionConflict.courtCount);
						if (diff.cockCheckChanged) setCockCheck(sessionConflict.cockCheckEnabled);
						if (diff.singleChanged) setSingleWomanIds(new Set(sessionConflict.singleWomanIds));
						if (diff.playersChanged) setSelected(new Set(sessionConflict.playerIds));
						setBaseline(sessionConflict);
						setSessionConflict(null);
						setSessionConflictLocalSnapshot(null);
						pendingStartRef.current = null;
					}}
				/>
			)}

			{/* 플레이어 편집 충돌 다이얼로그 */}
			{playerConflict && (
				<PlayerConflictDialog
					playerName={playerConflict.playerName}
					serverGender={playerConflict.server.gender}
					serverSkills={playerConflict.server.skills}
					localGender={playerConflict.localGender}
					localSkills={playerConflict.localSkills}
					onForceOverwrite={resolvePlayerConflict}
					onCancel={cancelPlayerConflict}
				/>
			)}
		</div>
	);
}
