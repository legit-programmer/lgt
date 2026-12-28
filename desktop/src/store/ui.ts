import { create } from "zustand";
import { applyWindowGlass } from "../lib/windowGlass";

export type View =
  | { kind: "home" }
  | { kind: "finished-work" }
  | { kind: "saved" }
  /** Setting up Everything; once it exists its conversation is an ordinary channel view. */
  | { kind: "everything" }
  | { kind: "channel"; channelId: string; anchorSeq?: number }
  | { kind: "agent-new"; returnTo?: View; harness?: string; addToChannelId?: string }
  | { kind: "agent-edit"; agentId: string; returnTo?: View; harness?: string }
  | { kind: "onboarding" }
  | { kind: "settings"; section?: SettingsSection };

/** The sections of the Settings screen (features/settings/SettingsScreen.tsx). */
export const SETTINGS_SECTIONS = ["profile", "appearance", "window", "everything", "apps", "checkpoints", "finished-work", "devices", "connection"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/**
 * "thread" shows one run's progress messages and tools; see features/channel/ThreadPanel.tsx.
 * "channel" shows another conversation beside Everything; see features/everything/ChannelPanel.tsx.
 */
export type DetailTab = "agents" | "run" | "artefacts" | "thread" | "channel";
export type Theme = "dark" | "light";
/** What the window's close button does when the workspace runs on this computer (components/ClosePrompt.tsx). */
export type CloseAction = "ask" | "background" | "quit";

interface UiState {
  view: View;
  detailOpen: boolean;
  detailTab: DetailTab;
  selectedArtefact: { channelId: string; cwd: string; path: string; generation: number } | null;
  openArtefact(channelId: string, cwd: string, path: string): void;
  clearArtefact(): void;
  runFilterAgentId: string | null;
  selectedRunId: string | null;
  /** The run whose thread is open in the detail panel. */
  threadRunId: string | null;
  threadReturn: Exclude<DetailTab, "thread"> | null;
  /** The conversation open in Everything's side panel. */
  sideChannel: { channelId: string; anchorSeq?: number } | null;
  /** The artefact panel's share of the channel's width (PaneDivider), a stored window preference. */
  artefactsShare: number;
  setArtefactsShare(share: number, persist: boolean): void;
  paletteOpen: boolean;
  newChannelOpen: boolean;
  theme: Theme;
  /** Frosted window glass (Windows shell only; see lib/windowGlass.ts). */
  frosted: boolean;
  sidebarOpen: boolean;
  /** The wide artefact preview may temporarily hide an open sidebar. */
  restoreSidebar: boolean;
  closeAction: CloseAction;
  setCloseAction(action: CloseAction): void;
  /** Notify when an agent needs the person while this window isn't in front (components/TrayHost.tsx). */
  notifyNeedsYou: boolean;
  toggleNotifyNeedsYou(): void;
  /** Visited views, for back and forward. */
  history: View[];
  historyIndex: number;
  navigate(view: View, options?: { replace?: boolean }): void;
  openChannel(channelId: string, anchorSeq?: number, options?: { replace?: boolean }): void;
  back(): void;
  forward(): void;
  toggleSidebar(): void;
  /** Show or hide the sidebar for now, without changing the stored preference (the phone drawer). */
  setSidebarOpen(open: boolean): void;
  setDetailOpen(open: boolean): void;
  showRuns(agentId: string | null, runId?: string | null): void;
  setDetailTab(tab: DetailTab): void;
  selectRun(runId: string | null): void;
  openThread(runId: string): void;
  closeThread(): void;
  openSideChannel(channelId: string, anchorSeq?: number): void;
  /** Return Everything's side panel to its settings and connected channels. */
  closeSideChannel(): void;
  setPaletteOpen(open: boolean): void;
  setNewChannelOpen(open: boolean): void;
  toggleTheme(): void;
  toggleFrosted(): void;
}

/** The view as a URL hash, so a window can be reloaded or deep-linked. */
export function viewToHash(view: View): string {
  switch (view.kind) {
    case "finished-work":
      return "#/finished-work";
    case "channel":
      return `#/c/${view.channelId}`;
    case "agent-new":
      return "#/agents/new";
    case "agent-edit":
      return `#/agents/${view.agentId}`;
    case "onboarding":
      return "#/onboarding";
    case "saved":
      return "#/saved";
    case "everything":
      return "#/everything";
    case "settings":
      return view.section ? `#/settings/${view.section}` : "#/settings";
    default:
      return "";
  }
}

export function viewFromHash(hash: string): View {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "finished-work") return { kind: "finished-work" };
  if (parts[0] === "c" && parts[1]) return { kind: "channel", channelId: decodeURIComponent(parts[1]) };
  if (parts[0] === "agents" && parts[1] === "new") return { kind: "agent-new" };
  if (parts[0] === "agents" && parts[1]) return { kind: "agent-edit", agentId: decodeURIComponent(parts[1]) };
  if (parts[0] === "onboarding") return { kind: "onboarding" };
  if (parts[0] === "saved") return { kind: "saved" };
  if (parts[0] === "everything") return { kind: "everything" };
  if (parts[0] === "settings") {
    const section = SETTINGS_SECTIONS.find((name) => name === parts[1]);
    return section ? { kind: "settings", section } : { kind: "settings" };
  }
  return { kind: "home" };
}

function syncHash(view: View) {
  const hash = viewToHash(view);
  if (window.location.hash !== hash) window.history.replaceState(null, "", hash || window.location.pathname);
}

// Theme, window glass, sidebar visibility, the close action and notifications are per-window display preferences, so they live in local storage.
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable; the preference still applies for this session.
  }
}

export const DEFAULT_ARTEFACTS_SHARE = 0.5;
/** Neither the conversation nor the artefact panel gets narrower than this while resizing. */
const MIN_PANE_PX = 320;

/** Keep a share within the bounds that leave both panes usable at this total width. */
export function clampShare(share: number, totalWidth: number): number {
  if (!Number.isFinite(share)) return DEFAULT_ARTEFACTS_SHARE;
  if (totalWidth < MIN_PANE_PX * 2) return DEFAULT_ARTEFACTS_SHARE;
  const min = MIN_PANE_PX / totalWidth;
  return Math.min(1 - min, Math.max(min, share));
}

function storedShare(): number {
  const value = Number(stored("lgt.artefactsShare"));
  return value > 0 && value < 1 ? value : DEFAULT_ARTEFACTS_SHARE;
}

function storedCloseAction(): CloseAction {
  const value = stored("lgt.closeAction");
  return value === "background" || value === "quit" ? value : "ask";
}

function storedTheme(): Theme {
  return stored("lgt.theme") === "light" ? "light" : "dark";
}

const HISTORY_LIMIT = 50;
const initialView = viewFromHash(window.location.hash);

/** Push a view onto the history, dropping forward entries; repeats of the current view are replaced. */
function pushed(history: View[], index: number, view: View, replace: boolean) {
  const current = history[index];
  if (replace || (current && viewToHash(current) === viewToHash(view))) {
    const next = history.slice();
    next[index] = view;
    return { history: next, historyIndex: index };
  }
  const next = [...history.slice(0, index + 1), view].slice(-HISTORY_LIMIT);
  return { history: next, historyIndex: next.length - 1 };
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  store("lgt.theme", theme);
}

function applySurface(frosted: boolean, theme: Theme) {
  store("lgt.surface", frosted ? "frosted" : "opaque");
  void applyWindowGlass(frosted, theme);
}

/** A thread or side conversation belongs to one channel, so leaving it (or closing it) returns the panel to Agents. */
function closedThread(state: Pick<UiState, "detailTab">): Partial<UiState> {
  return { threadReturn: null, threadRunId: null, sideChannel: null,
    ...(state.detailTab === "thread" || state.detailTab === "channel" ? { detailTab: "agents" } : {}) };
}

function sidebarForPreview(state: UiState, preview: boolean) {
  if (preview) return { sidebarOpen: false, restoreSidebar: state.restoreSidebar || state.sidebarOpen };
  return state.restoreSidebar ? { sidebarOpen: true, restoreSidebar: false } : {};
}

export const useUi = create<UiState>((set, get) => ({
  view: initialView,
  detailOpen: true,
  detailTab: "agents",
  selectedArtefact: null,
  openArtefact(channelId, cwd, path) {
    set({ detailOpen: true, detailTab: "artefacts", ...sidebarForPreview(get(), true),
      selectedArtefact: { channelId, cwd, path, generation: (get().selectedArtefact?.generation ?? 0) + 1 } });
  },
  clearArtefact() { set({ selectedArtefact: null }); },
  runFilterAgentId: null,
  selectedRunId: null,
  threadRunId: null,
  threadReturn: null,
  sideChannel: null,
  artefactsShare: storedShare(),
  setArtefactsShare(artefactsShare, persist) {
    if (persist) store("lgt.artefactsShare", artefactsShare.toFixed(3));
    if (get().artefactsShare !== artefactsShare) set({ artefactsShare });
  },
  paletteOpen: false,
  newChannelOpen: false,
  theme: storedTheme(),
  frosted: stored("lgt.surface") !== "opaque",
  restoreSidebar: false,
  sidebarOpen: stored("lgt.sidebar") !== "closed",
  closeAction: storedCloseAction(),
  setCloseAction(closeAction) {
    store("lgt.closeAction", closeAction);
    set({ closeAction });
  },
  notifyNeedsYou: stored("lgt.notifyNeedsYou") !== "off",
  toggleNotifyNeedsYou() {
    const notifyNeedsYou = !get().notifyNeedsYou;
    store("lgt.notifyNeedsYou", notifyNeedsYou ? "on" : "off");
    set({ notifyNeedsYou });
  },
  history: [initialView],
  historyIndex: 0,
  navigate(view, options) {
    syncHash(view);
    const { history, historyIndex } = get();
    set({ view, ...pushed(history, historyIndex, view, options?.replace ?? false) });
  },
  openChannel(channelId, anchorSeq, options) {
    const view: View = { kind: "channel", channelId, anchorSeq };
    syncHash(view);
    const { history, historyIndex } = get();
    set({ view, selectedRunId: null, ...closedThread(get()), ...pushed(history, historyIndex, view, options?.replace ?? false) });
  },
  back() {
    const { history, historyIndex } = get();
    if (historyIndex <= 0) return;
    const view = history[historyIndex - 1];
    syncHash(view);
    set({ view, historyIndex: historyIndex - 1, selectedRunId: null, ...closedThread(get()) });
  },
  forward() {
    const { history, historyIndex } = get();
    if (historyIndex >= history.length - 1) return;
    const view = history[historyIndex + 1];
    syncHash(view);
    set({ view, historyIndex: historyIndex + 1, selectedRunId: null, ...closedThread(get()) });
  },
  toggleSidebar() {
    const sidebarOpen = !get().sidebarOpen;
    store("lgt.sidebar", sidebarOpen ? "open" : "closed");
    set({ sidebarOpen, restoreSidebar: false });
  },
  setSidebarOpen(sidebarOpen) {
    if (get().sidebarOpen !== sidebarOpen || get().restoreSidebar) set({ sidebarOpen, restoreSidebar: false });
  },
  setDetailOpen(detailOpen) {
    set({ detailOpen, ...sidebarForPreview(get(), detailOpen && get().detailTab === "artefacts"),
      ...(!detailOpen ? closedThread(get()) : {}) });
  },
  showRuns(agentId, runId = null) {
    set({ detailOpen: true, detailTab: "run", ...sidebarForPreview(get(), false), runFilterAgentId: agentId, selectedRunId: runId });
  },
  setDetailTab(detailTab) {
    set({ detailTab, ...sidebarForPreview(get(), detailTab === "artefacts") });
  },
  selectRun(selectedRunId) {
    set({ selectedRunId });
  },
  openThread(threadRunId) {
    const { detailOpen, detailTab, threadReturn } = get();
    set({ detailOpen: true, detailTab: "thread", threadRunId, ...sidebarForPreview(get(), false),
      threadReturn: !detailOpen ? null : detailTab === "thread" ? threadReturn : detailTab });
  },
  closeThread() {
    const { threadReturn, detailTab } = get();
    if (detailTab !== "thread") return;
    set({ detailOpen: threadReturn !== null, detailTab: threadReturn ?? "agents", threadRunId: null, threadReturn: null,
      ...sidebarForPreview(get(), threadReturn === "artefacts") });
  },
  openSideChannel(channelId, anchorSeq) {
    set({ detailOpen: true, detailTab: "channel", sideChannel: { channelId, anchorSeq }, threadRunId: null, threadReturn: null });
  },
  closeSideChannel() {
    set(closedThread(get()));
  },
  setPaletteOpen(paletteOpen) {
    set({ paletteOpen });
  },
  setNewChannelOpen(newChannelOpen) {
    set({ newChannelOpen });
  },
  toggleTheme() {
    const theme = get().theme === "dark" ? "light" : "dark";
    applyTheme(theme);
    applySurface(get().frosted, theme);
    set({ theme });
  },
  toggleFrosted() {
    const frosted = !get().frosted;
    applySurface(frosted, get().theme);
    set({ frosted });
  },
}));

applyTheme(useUi.getState().theme);
applySurface(useUi.getState().frosted, useUi.getState().theme);
