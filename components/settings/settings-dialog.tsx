"use client";
/**
 * THE SETTINGS DIALOG (settings-app wave, 2026-09-20): the thin settings
 * page graduated into the designed surface — a centered modal over
 * everything, left section nav + one scrolling content column.
 *
 * Owner decisions this wave:
 * - Dialog, not a page: opens over whatever screen you're on (the payoff:
 *   appearance edits restyle the chat LIVE behind the dialog). Escape,
 *   backdrop, and ✕ all close. Modal-only — /settings redirects, so
 *   nothing links into a dead surface.
 * - Grouped section navigation, with small decorative
 *   Lucide icons for the built-in sections; active = bg-accent. Icons
 *   inherit the row's color, without a separate palette.
 * - The dialog is surface-agnostic by construction: the sections talk to
 *   /api/settings* and localStorage only, so this shell can be re-mounted
 *   as a true OS window in the Electron round with near-zero churn.
 *
 * The record + the single `write` seam moved here from the thin page:
 * one record instance for the whole dialog, sections write through it,
 * switching sections never refetches.
 */

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from "react";
import { BookOpenIcon, GraduationCapIcon, BotIcon, KeyIcon, KeyboardIcon, PaletteIcon, PlugIcon, PuzzleIcon, SettingsIcon, WaypointsIcon, XIcon, type LucideIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { LearningGuideButton } from "@/components/learning-guide";
import { PluginIdentityIcon } from "@/components/plugin-icon";
import { useInteractionLayers, type CloseOutcome } from "@/components/interaction-layers";
import {
	CURRENT_SETTINGS_VERSION,
	resolveExpandByDefault,
	type AppearanceSettings,
	type CompactionSettings,
	type DisclosureKind,
	type GraphSettings,
	type PluginInfo,
	type UserSettings,
} from "@/src/core";
import { useAppearance } from "./appearance.tsx";
import { SettingsSection } from "./controls.tsx";
import { UpdateSettings } from "./update-settings.tsx";
import { AgentSection, composePromptSwitch } from "./agent-section.tsx";
import type { ModelsSettings } from "@/src/core";
import { MENU_CLOSE_EVENT, MENU_OPEN_EVENT } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { KeysSection } from "./keys-section.tsx";
import { Hint } from "@/components/ui/hint";
import { AppearanceSection, GraphSection, StartExpandedSwitches } from "./appearance-section.tsx";
import { SubjectsSection } from "./subjects-section.tsx";
import { LearningSection } from "./learning-section.tsx";
import { KeyboardSection } from "./keyboard-section.tsx";
import { PluginsSection } from "./plugins-section.tsx";
import { PluginSettingsPage } from "./plugin-settings-page.tsx";
import { usePlugins } from "@/components/plugins";
import { ChatGPTUIProvider } from "./chatgpt-connection.tsx";
import { NativeSubscriptionUIProvider } from "./subscription-connections.tsx";

/** Owner (2026-09-20): hints earn their place — mechanics-explaining
 *  prose is out; only the keyboard note stays (storage location is a
 *  real question users ask). */
const SECTIONS = [
	{ id: "subjects", label: "Fächer & Hilfsmittel", icon: BookOpenIcon },
	{ id: "learning", label: "Lernen & ILM", icon: GraduationCapIcon },
	{ id: "keys", label: "Anbieter", icon: KeyIcon },
	{ id: "agent", label: "KI-Agent", icon: BotIcon },
	{ id: "appearance", label: "Darstellung", icon: PaletteIcon },
	{ id: "graph", label: "Wissensgraph", icon: WaypointsIcon },
	{ id: "keyboard", label: "Tastatur", icon: KeyboardIcon, hint: "Auf diesem Gerät gespeichert" },
	{ id: "general", label: "Allgemein", icon: SettingsIcon },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"] | "plugins" | "core-plugins" | `plugin:${string}`;

const sectionHints: Partial<Record<SectionId, string>> = {
	subjects: "Fächer, Zusammenfassungen und Tabellenwerke verwalten",
	learning: "Lernhinweise und Anzeige der ZSF-Referenzen anpassen",
	keys: "KI-Anbieter verbinden und Modelle einrichten",
	agent: "Werkzeuge und Anweisungen der KI anpassen",
	appearance: "Farben, Schrift und Layout anpassen",
	graph: "Darstellung des Wissensgraphen anpassen",
	keyboard: "Tastenkombinationen ansehen und ändern",
	general: "Version, Quellcode und neue Versionen ansehen",
	"core-plugins": "Mitgelieferte Erweiterungen ein- oder ausschalten",
	plugins: "Erweiterungen aus der Community suchen und verwalten",
};

/** `open(section?, row?)` — the optional ROW selects a subject, starts a new subject (@new), or deep-links into the Keys
 *  section with that row unfolded (zero-keys wave: the dictation error's
 *  click lands on the Deepgram row). `row` is the KEY ID (the env-var
 *  name, e.g. DEEPGRAM_API_KEY — KeysSection's openRow state), not the
 *  row's testid. */
const DialogContext = createContext<{ open: (section?: string, row?: string) => void }>({ open: () => {} });
// Authority belongs to the persistent Settings host, not a particular field or
// open/close lifetime: a delayed response must not roll back a newer ACK.
interface SettingsWriteOrder {
	issued: number;
	acknowledged: number;
	disclosureSave?: Promise<void>;
	record?: UserSettings;
	fileAccessError?: string | null;
	pendingWrites: number;
	promptDeletion?: Promise<void>;
	listeners: Set<(record: UserSettings, fileAccessError: string | null) => void>;
}
const newWriteOrder = (): SettingsWriteOrder => ({ issued: 0, acknowledged: 0, pendingWrites: 0, listeners: new Set() });
// Settings runs on supported browsers that predate Promise.withResolvers.
function settingsCompletion() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}
const WriteOrderContext = createContext<RefObject<SettingsWriteOrder> | null>(null);

/** AppShell-level mount: the sidebar row and the mod+, chord call this.
 *  `open(section)` lands the dialog on a specific section (the first-run
 *  setup flow deep-links to Keys when no provider key exists yet). */
export function SettingsDialogProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const interactions = useInteractionLayers();
	const layerId = useId();
	const writeOrder = useRef(newWriteOrder());
	const [show, setShow] = useState(false);
	const [landOn, setLandOn] = useState<SectionId>("keys");
	const [landOnRow, setLandOnRow] = useState<string | null>(null);
	const [navigationRequest, setNavigationRequest] = useState(0);
	const open = useCallback((section?: string, row?: string) => {
		// Returning to this singleton is a bounded request, not a forced pop.
		// Controlled layers may accept closure before React commits it.
		if (interactions.getLayer(layerId) && interactions.popTo(layerId) !== "closed") return;
		interactions.invalidateOpening();
		setNavigationRequest(request => request + 1);
		setLandOn(section ? section as SectionId : "keys");
		setLandOnRow(row ?? null);
		setShow(true);
	}, [interactions, layerId]);
	const close = useCallback((): CloseOutcome => { setShow(false); return "closed"; }, []);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	useEffect(() => {
		const onPluginSettings = (event: Event) => {
			const pluginId: unknown = (event as CustomEvent<unknown>).detail;
			if (typeof pluginId === "string") open(`plugin:${pluginId}`);
		};
		window.addEventListener("lh:open-plugin-settings", onPluginSettings);
		return () => window.removeEventListener("lh:open-plugin-settings", onPluginSettings);
	}, [open]);
	return (
		<ChatGPTUIProvider><NativeSubscriptionUIProvider><WriteOrderContext.Provider value={writeOrder}><DialogContext.Provider value={{ open }}>
			{children}
			{show && (
				<SettingsDialog onClose={close} initialSection={landOn} initialRow={landOnRow} navigationRequest={navigationRequest} layerId={layerId} />
			)}
		</DialogContext.Provider></WriteOrderContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>
	);
}

export function useSettingsDialog() {
	return useContext(DialogContext);
}

export function useSettingsWriter() {
	const { onAppearanceChange } = useAppearance();
	const inheritedWriteOrder = useContext(WriteOrderContext);
	const standaloneWriteOrder = useRef(newWriteOrder());
	const writeOrder = inheritedWriteOrder ?? standaloneWriteOrder;
	const [error, setError] = useState<string | null>(null);
	/** ONE writer for the whole dialog: PUT the whole section, keep the
	 *  record mirror in sync, surface route errors inline (a 400 is a
	 *  schema mistake caught by the validation surface). */
	const write = useCallback(
		async (
			section: "general" | "agent" | "models" | "appearance" | "graph" | "compaction",
			body: object,
			confirms?: (stored: UserSettings) => boolean,
		): Promise<boolean> => {
			const authority = writeOrder.current;
			while (authority.promptDeletion) await authority.promptDeletion;
			const ticket = ++authority.issued;
			authority.pendingWrites++;
			setError(null);
			try {
				const res = await fetch(`/api/settings/${section}`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				if (!res.ok) {
					const detail = (await res.json().catch(() => ({}))) as {
						error?: string;
					};
					if (ticket === writeOrder.current.issued) setError(`${section}: ${detail.error ?? res.status}`);
					return false;
				}
				// Only the acknowledged record is canonical: never substitute the
				// request body, including when normalization leaves the old value.
				const reply = (await res.json().catch(() => null)) as { settings?: UserSettings; fileAccessError?: string } | null;
				const stored = reply?.settings;
				if (!stored || typeof stored !== "object" || Array.isArray(stored) || stored.version !== 1 ||
					!stored[section] || typeof stored[section] !== "object" || Array.isArray(stored[section])) {
					if (ticket === writeOrder.current.issued) setError(`Die Einstellungen konnten nicht bestätigt werden. Deine Eingaben bleiben erhalten.`);
					return false;
				}
				if (ticket >= writeOrder.current.acknowledged) {
					writeOrder.current.acknowledged = ticket;
					writeOrder.current.record = stored;
					writeOrder.current.fileAccessError = reply?.fileAccessError ?? null;
					for (const apply of writeOrder.current.listeners) apply(stored, writeOrder.current.fileAccessError);
					// Every accepted response is a full canonical record, including
					// appearance saved by an earlier, still-pending section request.
					onAppearanceChange(stored.appearance);
				}
				notifySettingsSaved(section);
				return confirms?.(stored) ?? true;
			} catch (error) {
				if (ticket === writeOrder.current.issued) setError(`${section}: ${error instanceof Error ? error.message : String(error)}`);
				return false;
			} finally {
				authority.pendingWrites--;
			}
		},
		[onAppearanceChange, writeOrder],
	);

	return { writeOrder, write, error, setError };
}

function SettingsDialog({
	onClose,
	initialSection,
	initialRow,
	navigationRequest,
	layerId,
}: {
	onClose: () => CloseOutcome;
	initialSection: SectionId;
	navigationRequest: number;
	layerId: string;
	/** The subject or keys-section row to open (see DialogContext above). */
	initialRow: string | null;
}) {
	// The shared untransformed boundary also contains this modal's portaled menus.
	return <SettingsDialogBody onClose={onClose} initialSection={initialSection}
		initialRow={initialRow} navigationRequest={navigationRequest}
		renderFrame={frame => <HostDialog open layerId={layerId} ownerId={null}
			onClose={onClose} frame={frame} aria-label="Einstellungen"
			backdropProps={{
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80",
				"data-testid": "settings-backdrop",
			}}>{frame.props.children}</HostDialog>} />;
}

/** The dialog without the portal/backdrop — the SSR-testable frame
 *  (portals render nothing under renderToStaticMarkup). */
export function SettingsDialogBody({
	onClose,
	initialSection = "keys",
	initialRow = null,
	navigationRequest = 0,
	renderFrame,
}: {
	onClose: () => void;
	/** The runtime supplies the shared modal shell; standalone SSR retains the frame. */
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	initialSection?: SectionId;
	/** Repeated opens must retarget even when the requested section is unchanged. */
	navigationRequest?: number;
	/** The subject or keys row to open on arrival (null = none). While-open
	 *  retargets follow it exactly like initialSection below. */
	initialRow?: string | null;
}) {
	const { open: openSettings } = useSettingsDialog();
	const { writeOrder, write, error } = useSettingsWriter();
	const { snapshot } = usePlugins();
	const [record, setRecord] = useState<UserSettings | null | undefined>(
		undefined,
	);
	const [retry, setRetry] = useState(0);
	const [fileAccessError, setFileAccessError] = useState<string | null>(null);
	// MenuShell open-count — drives the content column's scroll lock.
	const [openMenus, setOpenMenus] = useState(0);
	const contentRef = useRef<HTMLDivElement | null>(null);
	// Scroll-lock (fix wave, owner ruling: the scrollbar MAY stay,
	// scrolling must NOT happen, nothing may move): the content column
	// keeps overflow-y-auto — the scrollbar and every width stay exactly
	// as they are — and while any MenuShell is open, non-passive wheel +
	// touchmove listeners on the column preventDefault. React attaches
	// synthetic wheel/touch passively at the root, so this needs the
	// native-listener ref seam.
	useEffect(() => {
		const el = contentRef.current;
		if (!el || openMenus === 0) return;
		const block = (e: Event) => e.preventDefault();
		el.addEventListener("wheel", block, { passive: false });
		el.addEventListener("touchmove", block, { passive: false });
		return () => {
			el.removeEventListener("wheel", block);
			el.removeEventListener("touchmove", block);
		};
	}, [openMenus]);

	useEffect(() => {
		const onOpen = () => setOpenMenus((n) => n + 1);
		const onClose = () => setOpenMenus((n) => Math.max(0, n - 1));
		window.addEventListener(MENU_OPEN_EVENT, onOpen);
		window.addEventListener(MENU_CLOSE_EVENT, onClose);
		return () => {
			window.removeEventListener(MENU_OPEN_EVENT, onOpen);
			window.removeEventListener(MENU_CLOSE_EVENT, onClose);
		};
	}, []);
	const [active, setActive] = useState<SectionId>(initialSection);
	// A deep-link fired while the dialog is ALREADY open (first exercised by
	// the wave-6 embedding picker's "Add a provider key first…" link — the
	// picker itself died with wave 7, the mechanism is general) changes
	// initialSection under our feet — follow it, or the link silently does
	// nothing.
	useEffect(() => {
		setActive(initialSection);
	}, [initialSection, navigationRequest]);

	const enabledPlugins = snapshot.plugins.filter(plugin => plugin.info.enabled && (plugin.info.origin === "core" || snapshot.communityEnabled));
	const activePluginId = active.startsWith("plugin:") ? active.slice("plugin:".length) : null;
	const installedPlugin = snapshot.plugins.find(plugin => plugin.info.id === activePluginId);
	const restrictedPlugin = installedPlugin?.info.origin === "community" && !snapshot.communityEnabled;
	const activePlugin = restrictedPlugin ? undefined : installedPlugin;
	// Keep a deep link pending while discovery loads. Restricted and uninstalled
	// destinations return to management without retaining the previous page.
	const missingPlugin = activePluginId !== null && (restrictedPlugin || (!activePlugin && !snapshot.loading));
	const management = installedPlugin?.info.origin === "core" ? "core-plugins" : "plugins";
	useEffect(() => {
		if (missingPlugin) setActive(management);
	}, [missingPlugin, management]);
	const selected = missingPlugin ? management : active;
	const navSections: ({ id: SectionId; label: string } & ({ icon: LucideIcon } | { plugin: PluginInfo }))[] = [
		...SECTIONS,
		{ id: "core-plugins", label: "Integrierte Plugins", icon: PlugIcon },
		{ id: "plugins", label: "Community-Plugins", icon: PuzzleIcon },
		...enabledPlugins.map(({ info }) => ({ id: `plugin:${info.id}` as const, label: info.manifest?.name ?? info.id, plugin: info })),
	];

	// A save may finish after its original dialog closes. Publish its
	// acknowledged snapshot to whichever Settings instance is mounted now.
	useEffect(() => {
		const authority = writeOrder.current;
		const apply = (record: UserSettings, fileAccessError: string | null) => {
			setRecord(record);
			setFileAccessError(fileAccessError);
		};
		authority.listeners.add(apply);
		return () => { authority.listeners.delete(apply); };
	}, [writeOrder]);

	// Fetch on mount or after an explicit retry. 200 {settings: null} is FIRST BOOT.
	// A GET started before a newer acknowledged save cannot roll it back.
	useEffect(() => {
		const authority = writeOrder.current;
		const acknowledgedAtRead = authority.acknowledged;
		let alive = true;
		const applyLoaded = (loaded: UserSettings | null, fileAccessError: string | null = null) => {
			if (!alive) return;
			const unchanged = authority.acknowledged === acknowledgedAtRead;
			if (unchanged && loaded) {
				authority.record = loaded;
				authority.fileAccessError = fileAccessError;
			}
			setRecord(unchanged ? loaded : authority.record ?? loaded);
			setFileAccessError(unchanged ? fileAccessError : authority.fileAccessError ?? null);
		};
		fetch("/api/settings")
			.then((r) =>
				r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`)),
			)
			.then((body: { settings: UserSettings | null; fileAccessError?: string }) =>
				applyLoaded(body.settings ?? { version: CURRENT_SETTINGS_VERSION }, body.fileAccessError ?? null),
			)
			.catch(() => applyLoaded(null));
		return () => { alive = false; };
	}, [writeOrder, retry]);

	async function deletePromptOverride(path: string, remove: () => Promise<boolean>) {
		const authority = writeOrder.current;
		// DELETE only acknowledges a key removal. Don't patch a mirror that
		// hasn't seen preceding full-record ACKs, and never queue a delete.
		if (authority.promptDeletion || authority.pendingWrites) return "settings-busy" as const;
		const settled = settingsCompletion();
		authority.promptDeletion = settled.promise;
		try {
			if (!await remove()) return "delete-failed" as const;
			const stored = authority.record;
			if (stored?.agent?.prompts?.[path] !== undefined) {
				const patched = { ...stored, agent: composePromptSwitch(stored.agent, path, false) };
				authority.acknowledged = ++authority.issued;
				authority.record = patched;
				for (const apply of authority.listeners) apply(patched, authority.fileAccessError ?? null);
			}
			return "deleted" as const;
		} finally {
			authority.promptDeletion = undefined;
			settled.resolve();
		}
	}

	// Each click flips the last acknowledged value. Keep the queue on the
	// Settings host so closing and reopening the dialog cannot reorder saves.
	function toggleDisclosure(kind: DisclosureKind) {
		const authority = writeOrder.current;
		const save = async () => {
			const appearance = authority.record?.appearance;
			const open = resolveExpandByDefault(appearance?.expandByDefault)[kind];
			await write("appearance", { ...appearance, expandByDefault: { ...appearance?.expandByDefault, [kind]: !open } });
		};
		authority.disclosureSave = (authority.disclosureSave ?? Promise.resolve()).then(save);
	}

	// Keys loads its controls after the rest of the dialog.
	const [groups, setGroups] = useState<string[]>([]);
	const refreshGroups = useCallback(() => {
		const headings = contentRef.current?.querySelectorAll<HTMLElement>("[data-settings-group]");
		setGroups(Array.from(headings ?? [], node => node.dataset.settingsGroup!));
	}, []);
	const loaded = !!record;
	useLayoutEffect(() => {
		if (contentRef.current) contentRef.current.scrollTop = 0;
		refreshGroups();
	}, [selected, loaded, navigationRequest, refreshGroups]);

	const categories: Partial<Record<SectionId, string>> = {
		subjects: "Studium", keys: "KI", appearance: "App", "core-plugins": "Plugins",
	};
	const frame = (
		<div
			tabIndex={-1}
			role="dialog"
			aria-modal="true"
			aria-label="Einstellungen"
			data-testid="settings-dialog"
			className="settings-dialog-pop settings-frame flex h-[min(740px,90dvh)] w-[1000px] max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl max-md:h-dvh max-md:max-w-full max-md:rounded-none max-md:border-0"
			onClick={e => e.stopPropagation()}
		>
			<header className="flex min-h-15 shrink-0 items-center border-b border-border/70 md:min-h-17">
				<h2 className="hidden w-56 shrink-0 self-stretch items-center border-r border-border/60 bg-background/65 px-6 font-title text-xl tracking-tight md:flex">Einstellungen</h2>
				<div className="flex min-w-0 flex-1 items-center gap-3 px-4 md:pl-8 md:pr-5">
					<h3 className="hidden min-w-0 flex-1 truncate font-sans text-2xl font-semibold tracking-tight md:block">
						{navSections.find(s => s.id === selected)?.label ?? "Einstellungen"}
					</h3>
					<select aria-label="Einstellungsbereiche" className="min-w-0 flex-1 rounded-lg border bg-background px-2 py-2 font-sans text-base font-semibold md:hidden"
						value={selected} onChange={event => setActive(event.target.value as SectionId)}>
						{navSections.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
					</select>
					{groups.length > 1 && <select aria-label="Zum Abschnitt springen" value="" className="w-29 shrink-0 rounded-lg border border-border/70 bg-card px-2 py-1.5 font-sans text-sm hover:bg-accent md:w-36"
						onChange={event => {
							const group = contentRef.current?.querySelectorAll<HTMLElement>("[data-settings-group]")[Number(event.target.value)];
							group?.focus({ preventScroll: true });
							group?.scrollIntoView?.({ block: "start" });
						}}>
						<option value="" disabled>Springen zu…</option>
						{groups.map((label, index) => <option key={index} value={index}>{label}</option>)}
					</select>}
					<LearningGuideButton openSettings={openSettings} closeSettings={onClose} />
					<Hint label="Schliessen" binding="escape" side="left">
						<button type="button" aria-label="Einstellungen schliessen" data-testid="settings-close"
							className="grid size-9 shrink-0 place-items-center rounded-lg text-foreground/75 transition-colors hover:bg-accent hover:text-foreground"
							onClick={onClose}>
							<XIcon className="size-5" aria-hidden="true"/>
						</button>
					</Hint>
				</div>
			</header>

			<div className="flex min-h-0 flex-1">
				<nav aria-label="Einstellungsbereiche" data-testid="settings-nav"
					className="hidden min-h-0 w-56 shrink-0 flex-col gap-0.5 overflow-y-auto overscroll-contain border-r border-border/60 bg-background/65 px-3 py-5 md:flex">
					{navSections.map(s => (
						<div key={s.id} className="shrink-0 not-first:has-[h4]:mt-5">
							{categories[s.id] && <h4 className="mb-1.5 px-3 font-ui text-xs font-medium uppercase tracking-wider text-muted-foreground">{categories[s.id]}</h4>}
							<button type="button" data-testid={`settings-nav-${s.id}`} aria-current={selected === s.id} title={sectionHints[s.id] ?? `Einstellungen für ${s.label} öffnen`}
								className={`flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left font-sans text-base transition-colors ${
									selected === s.id ? "bg-accent font-semibold text-foreground ring-1 ring-inset ring-foreground/10" : "text-foreground/75 hover:bg-accent/60 hover:text-foreground"
								}`}
								onClick={() => setActive(s.id)}
							>
								{"icon" in s ? <s.icon aria-hidden="true" focusable="false" className="size-4 shrink-0" />
									: <PluginIdentityIcon info={s.plugin} className="size-3.5 shrink-0" />}
								<span className="min-w-0 wrap-anywhere">{s.label}</span>
							</button>
						</div>
					))}
				</nav>

				{/* Content column — one section at a time, this scrolls — and
				    LOCKS while any MenuShell is open (owner ruling: no
				    scrolling with a dropdown down; MenuShell announces
				    open/close, the count keeps overlap honest). The lock
				    intercepts wheel/touch instead of hiding the scrollbar —
				    nothing may shift when the lock engages. */}
				<div
					ref={contentRef}
					className="@container/pane min-w-0 flex-1 overflow-y-auto overscroll-contain scroll-pt-5 scroll-pb-20 font-sans"
					data-testid="settings-content"
				>
					{error && !activePluginId && selected !== "plugins" && selected !== "core-plugins" && (
						<p
							role="alert"
							className="sticky top-0 z-10 border-b border-error/40 bg-card px-6 py-3 text-sm text-error"
							data-testid="settings-error"
						>
							{error}
						</p>
					)}
					{selected === "plugins" || selected === "core-plugins" ? <PluginsSection origin={selected === "core-plugins" ? "core" : "community"} onOpenSettings={pluginId => setActive(`plugin:${pluginId}`)} />
						: activePlugin ? <PluginSettingsPage key={`${activePlugin.info.id}/${activePlugin.info.revision}`} plugin={activePlugin} />
							: activePluginId !== null ? <p role="status" className="px-6 py-5 text-xs text-muted-foreground">Plugins werden geladen…</p>
								: record === undefined ? (
						<p className="px-6 py-5 text-xs text-muted-foreground/70">
							Einstellungen werden geladen…
						</p>
					) : record === null ? (
						<div className="flex flex-wrap items-center gap-3 px-6 py-5">
							<p role="alert" className="text-sm">Die Einstellungen konnten nicht geladen werden.</p>
							<button type="button" title="Einstellungen erneut laden" className="rounded-lg border px-3 py-1.5 text-sm hover:bg-accent"
								onClick={() => { setRecord(undefined); setRetry(n => n + 1); }}>Erneut versuchen</button>
						</div>
					) : (
						<div>
							{active === "subjects" && <SubjectsSection key={navigationRequest} initialRow={initialSection === "subjects" ? initialRow : null} />}
							{active === "learning" && <LearningSection record={record} write={write} />}
							{active === "general" && (
								<SettingsSection
									title="Allgemein"
									testid="section-general"
								>
									<UpdateSettings
										autoUpdate={record.general?.autoUpdate ?? true}
										onAutoUpdateChange={(on) =>
											void write("general", { ...record.general, autoUpdate: on })
										}
									/>
								</SettingsSection>
							)}
							{active === "keys" && (
								<SettingsSection title="Anbieter" testid="section-keys">
									<KeysSection initialRow={initialSection === "keys" ? initialRow ?? undefined : undefined} onReady={refreshGroups} />
								</SettingsSection>
							)}
							{active === "agent" && (
								<SettingsSection
									title="KI-Agent"
									testid="section-agent"
								>
									<AgentSection
										agent={record.agent}
										fileAccessError={fileAccessError}
										models={record.models}
										graph={record.graph}
										compaction={record.compaction}
										onModelsChange={(next: ModelsSettings) =>
											void write("models", next)
										}
										onSectionChange={(next, confirms) =>
											write("agent", next, confirms && (stored => confirms(stored.agent ?? {})))
										}
										onDeletePromptOverride={deletePromptOverride}
										onCompactionChange={(next: CompactionSettings) =>
											write("compaction", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "appearance" && (
								<SettingsSection
									title="Darstellung"
									testid="section-appearance"
								>
									<AppearanceSection
										appearance={record.appearance}
										onSectionChange={(next: AppearanceSettings) =>
											write("appearance", next)
										}
									/>
									<StartExpandedSwitches onToggle={toggleDisclosure} />
								</SettingsSection>
							)}
							{active === "graph" && (
								<SettingsSection
									title="Wissensgraph"
									testid="section-graph"
								>
									<GraphSection
										graph={record.graph}
										onSectionChange={(next: GraphSettings) =>
											write("graph", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "keyboard" && (
								<SettingsSection
									title="Tastatur"
									hint="Auf diesem Gerät gespeichert"
									testid="section-keyboard"
								>
									<KeyboardSection />
								</SettingsSection>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}
