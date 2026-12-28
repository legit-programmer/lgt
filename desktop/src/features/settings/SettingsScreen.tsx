import { useQuery } from "@tanstack/react-query";
import { AppWindow, Bookmark, Inbox, Link, MonitorSmartphone, Palette, Plug, UserRound, Waypoints } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { cliState, harnessTitle, modelTitle } from "../../lib/agents";
import { api, ApiError, backendUrl, isRemoteConnection, isTauri } from "../../api/client";
import type { Harness, SummarizerHarness } from "../../api/types";
import { ProviderLogo } from "../../components/ProviderLogo";
import { TopBarSlot } from "../../components/TopBar";
import { isMobile } from "../../lib/platform";
import { windowGlassAvailable } from "../../lib/windowGlass";
import { SETTINGS_SECTIONS, useUi, type CloseAction, type SettingsSection } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import { AppsSettings } from "./AppsSettings";
import { ConnectionDialog } from "./ConnectionDialog";
import { DevicesSettings } from "./DevicesSettings";
import { EverythingSettings } from "./EverythingSettings";
import "./SettingsScreen.css";

const SECTION_LABEL: Record<SettingsSection, string> = {
  profile: "Profile",
  appearance: "Appearance",
  window: "Window",
  everything: "Everything",
  apps: "Connected apps",
  checkpoints: "Checkpoints",
  "finished-work": "Finished work",
  devices: "Devices",
  connection: "Connection",
};

const SECTION_ICON: Record<SettingsSection, ReactNode> = {
  profile: <UserRound />,
  appearance: <Palette />,
  window: <AppWindow />,
  everything: <Waypoints />,
  apps: <Plug />,
  checkpoints: <Bookmark />,
  "finished-work": <Inbox />,
  devices: <MonitorSmartphone />,
  connection: <Link />,
};

/** Settings page (#/settings/<section>): workspace preferences from the server, plus this window's display preferences. */
export function SettingsScreen() {
  const view = useUi((s) => s.view);
  const navigate = useUi((s) => s.navigate);
  const [localAdmin, setLocalAdmin] = useState(false);
  useEffect(() => {
    let current = true;
    void api.connectionInfo().then((info) => { if (current) setLocalAdmin(info.local_admin); }, reportError);
    return () => { current = false; };
  }, []);

  // Device pairing is administered only from the computer running the workspace.
  // Only the desktop app has a window whose close button needs a choice.
  const sections = SETTINGS_SECTIONS.filter((name) =>
    (name !== "devices" || localAdmin) && (name !== "window" || (isTauri() && !isMobile)));
  const requested = view.kind === "settings" ? view.section : undefined;
  const section = requested && sections.includes(requested) ? requested : "profile";

  return (
    <div className="form-screen fv-pane-glass">
      <TopBarSlot target="title">
        <h1 className="topbar-heading">Settings</h1>
      </TopBarSlot>
      <div className="form-scroll">
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            {sections.map((name) => (
              <button key={name} type="button" aria-current={name === section ? "page" : undefined}
                onClick={() => navigate({ kind: "settings", section: name }, { replace: true })}>
                {SECTION_ICON[name]}
                {SECTION_LABEL[name]}
              </button>
            ))}
          </nav>
          <div className="settings-main">
            <h2 className="settings-title">{SECTION_LABEL[section]}</h2>
            {section === "profile" ? <ProfileSettings /> : null}
            {section === "appearance" ? <AppearanceSettings /> : null}
            {section === "window" ? <WindowSettings /> : null}
            {section === "everything" ? <EverythingSettings /> : null}
            {section === "apps" ? <AppsSettings localAdmin={localAdmin} /> : null}
            {section === "checkpoints" ? <CheckpointSettings /> : null}
            {section === "finished-work" ? <FinishedWorkSettings /> : null}
            {section === "devices" ? <DevicesSettings /> : null}
            {section === "connection" ? <ConnectionSettings /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function ProfileSettings() {
  const me = useWorkspace((s) => s.me);
  const [name, setName] = useState(me?.display_name ?? "");
  const [saving, setSaving] = useState(false);
  useEffect(() => { setName(me?.display_name ?? ""); }, [me?.display_name]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      useWorkspace.setState({ me: await api.updateMe(trimmed) });
    } catch (error) {
      reportError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="fv-field">
      <label htmlFor="settings-display-name">Display name</label>
      <div className="settings-inline">
        <input id="settings-display-name" className="fv-input" value={name} maxLength={100}
          onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="fv-btn fv-btn--primary"
          disabled={saving || !name.trim() || name.trim() === me?.display_name}>Save</button>
      </div>
      <span className="fv-hint">Shown on your messages in every conversation.</span>
    </form>
  );
}

function AppearanceSettings() {
  const theme = useUi((s) => s.theme);
  const toggleTheme = useUi((s) => s.toggleTheme);
  const frosted = useUi((s) => s.frosted);
  const toggleFrosted = useUi((s) => s.toggleFrosted);
  return (
    <>
      <div className="fv-field">
        <span className="fv-field-label">Theme</span>
        <div className="fv-segmented" role="group" aria-label="Theme">
          {(["dark", "light"] as const).map((option) => (
            <button key={option} type="button" aria-pressed={theme === option}
              onClick={() => { if (theme !== option) toggleTheme(); }}>
              {option === "dark" ? "Dark" : "Light"}
            </button>
          ))}
        </div>
        <span className="fv-hint">Saved for this window.</span>
      </div>
      {windowGlassAvailable() ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="fv-field-label" id="settings-frosted">Frosted window</span>
            <span className="fv-hint">Lets the desktop show through the window. Uses more of the GPU.</span>
          </div>
          <button type="button" role="switch" className="fv-switch" aria-checked={frosted}
            aria-labelledby="settings-frosted" onClick={toggleFrosted} />
        </div>
      ) : null}
    </>
  );
}

const CLOSE_OPTIONS: { value: CloseAction; label: string; hint: string }[] = [
  { value: "ask", label: "Ask every time", hint: "Shows a prompt when you close the window." },
  { value: "background", label: "Keep running in background", hint: "Hides the window and keeps Lgt in the system tray, so agents finish their work and you still hear when one needs you." },
  { value: "quit", label: "Quit and stop agents", hint: "Closes the window and stops the workspace, including any running agents." },
];

function WindowSettings() {
  const closeAction = useUi((s) => s.closeAction);
  const setCloseAction = useUi((s) => s.setCloseAction);
  const notifyNeedsYou = useUi((s) => s.notifyNeedsYou);
  const toggleNotifyNeedsYou = useUi((s) => s.toggleNotifyNeedsYou);
  const remote = isRemoteConnection();
  return (
    <>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="fv-field-label" id="settings-notify">Notify me when an agent needs you</span>
          <span className="fv-hint">Shows its question on your desktop while this window is closed or behind another one. Click it to open the conversation.</span>
        </div>
        <button type="button" role="switch" className="fv-switch" aria-checked={notifyNeedsYou}
          aria-labelledby="settings-notify" onClick={toggleNotifyNeedsYou} />
      </div>
      <div className="fv-field">
        <span className="fv-field-label" id="settings-close-action">When you close the window</span>
        <div className="settings-choices" role="radiogroup" aria-labelledby="settings-close-action">
          {CLOSE_OPTIONS.map((option) => (
            <button key={option.value} type="button" role="radio" aria-checked={closeAction === option.value}
              className={`settings-choice${closeAction === option.value ? " is-selected" : ""}`}
              onClick={() => setCloseAction(option.value)}>
              <span className="fv-radio" data-checked={closeAction === option.value} />
              <span className="settings-choice-text">
                <span className="settings-choice-label">{option.label}</span>
                <span className="fv-hint">{option.hint}</span>
              </span>
            </button>
          ))}
        </div>
        <span className="fv-hint">
          {remote
            ? "This app is paired with a workspace on another computer. Closing keeps Lgt in the system tray unless you choose to quit, and neither stops that workspace."
            : "Saved for this window. The power button next to your profile always quits and stops agents."}
        </span>
      </div>
    </>
  );
}

function FinishedWorkSettings() {
  const state = useWorkspace((s) => s.finishedWork);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (state) return;
    let current = true;
    void api.finishedWork().then((value) => {
      if (current && !useWorkspace.getState().finishedWork) useWorkspace.setState({ finishedWork: value });
    }, (failure) => { if (current) setError(failure instanceof ApiError && failure.status === 404
      ? "This backend is older than the app. Quit Lgt and start it again."
      : failure instanceof Error ? failure.message : "Could not load Finished work."); });
    return () => { current = false; };
  }, [state]);

  const toggle = async () => {
    if (!state) return;
    setSaving(true);
    setError(null);
    try {
      // The authoritative finished_work frame also reaches other windows and paired clients.
      await api.setFinishedWork(!state.enabled);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save Finished work.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="fv-field-label" id="settings-finished-work">Show Finished work inbox</span>
          <span className="fv-hint">Collect finished runs you started in channels and direct messages. Review them separately from unread messages. Agent follow-ups and skill invocations are excluded.</span>
        </div>
        <button type="button" role="switch" className="fv-switch" aria-checked={state?.enabled ?? false}
          aria-labelledby="settings-finished-work" disabled={!state || saving} onClick={() => void toggle()} />
      </div>
      <p className="fv-hint">Off by default. Turning it off hides the inbox without clearing your reviews.</p>
      {error ? <p className="fv-error-text" role="alert">{error}</p> : null}
    </>
  );
}

function CheckpointSettings() {
  const settings = useWorkspace((s) => s.workspaceSettings);
  const harnesses = useQuery({ queryKey: ["harnesses"], queryFn: api.harnesses });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  // The socket snapshot normally carries these. A backend started before they existed answers 404.
  useEffect(() => {
    if (settings) return;
    let current = true;
    void api.workspaceSettings().then(
      (value) => { if (current) useWorkspace.setState({ workspaceSettings: value }); },
      (failure) => {
        if (!current) return;
        if (failure instanceof ApiError && failure.status === 404) setUnsupported(true);
        else reportError(failure);
      },
    );
    return () => { current = false; };
  }, [settings]);

  const choose = async (harness: SummarizerHarness, model: string | null) => {
    setSaving(true);
    setError(null);
    try {
      useWorkspace.setState({ workspaceSettings: await api.setCheckpointSummarizer(harness, model) });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the summary model.");
    } finally {
      setSaving(false);
    }
  };

  if (unsupported) {
    return <p className="fv-hint" role="alert">This backend is older than the app. Quit Lgt and start it again to choose a summary model.</p>;
  }
  if (!settings) return <p className="fv-meta" role="status">Loading…</p>;

  const { checkpoint_summarizer: chosen, checkpoints } = settings;
  const catalog = (harnesses.data ?? []).filter((h): h is Harness & { harness: SummarizerHarness } =>
    h.harness === "claude" || h.harness === "codex");
  const selected = catalog.find((h) => h.harness === chosen.harness);
  const other: SummarizerHarness = chosen.harness === "claude" ? "codex" : "claude";
  const otherFound = catalog.find((h) => h.harness === other)?.found ?? false;
  const configured = chosen.default_models[chosen.harness];
  const model = selected?.models.find((m) => m.id === chosen.model);
  const offered = chosen.model === null || !selected || !!model || !!selected.error;

  return (
    <>
      <p className="settings-lede">
        Channels set to <strong>Automatic summaries</strong> condense older history after a completed run, so a fresh
        session starts from a summary plus recent messages. Choose which CLI and model write those summaries.
      </p>

      <section className="settings-group" aria-labelledby="settings-summarizer">
        <h3 className="fv-label" id="settings-summarizer">Summary model</h3>
        <div className="cli-grid" role="radiogroup" aria-label="Summarizer CLI">
          {catalog.map((harness) => (
            <SummarizerCard key={harness.harness} harness={harness} selected={harness.harness === chosen.harness}
              disabled={saving || !harness.found}
              onSelect={() => { if (harness.harness !== chosen.harness) void choose(harness.harness, null); }} />
          ))}
          {harnesses.isLoading ? <p className="fv-meta">Looking for CLIs on this machine…</p> : null}
        </div>

        <div className="fv-field">
          <span className="fv-field-label">Model</span>
          <div className="fv-segmented model-picker" role="group" aria-label="Summary model">
            <button type="button" aria-pressed={chosen.model === null} disabled={saving}
              onClick={() => { if (chosen.model !== null) void choose(chosen.harness, null); }}>
              {configured ? `Default · ${modelTitle(configured)}` : "Default"}
            </button>
            {selected?.models.map((m) => (
              <button type="button" key={m.id} aria-pressed={chosen.model === m.id} disabled={saving}
                onClick={() => { if (chosen.model !== m.id) void choose(chosen.harness, m.id); }}>
                {m.label}
              </button>
            ))}
            {chosen.model && !model ? <button type="button" aria-pressed disabled>{modelTitle(chosen.model)}</button> : null}
          </div>
          {selected?.error ? <span className="fv-error-text">{selected.error}</span> : null}
          <span className={offered ? "fv-hint" : "fv-error-text"}>
            {chosen.model
              ? model
                ? `${model.label} · ${model.description}`
                : offered
                  ? `Uses ${chosen.model}.`
                  : `${harnessTitle(chosen.harness)} no longer offers ${chosen.model}. Choose another model.`
              : configured
                ? `Uses ${modelTitle(configured)}, the model set in your config file.`
                : `Leaves the choice to the ${harnessTitle(chosen.harness)} CLI.`}
          </span>
        </div>
        <p className="fv-hint">
          {otherFound
            ? `If ${harnessTitle(chosen.harness)} can't write a summary, Lgt tries ${harnessTitle(other)} with its default model.`
            : `${harnessTitle(other)} isn't installed, so there's no fallback if ${harnessTitle(chosen.harness)} fails.`}
        </p>
        {error ? <p className="fv-error-text" role="alert">{error}</p> : null}
      </section>

      <section className="settings-group" aria-labelledby="settings-checkpoint-limits">
        <h3 className="fv-label" id="settings-checkpoint-limits">When summaries happen</h3>
        <dl className="settings-facts">
          <dt>Starts after</dt>
          <dd>{chars(checkpoints.threshold_chars)} of new history</dd>
          <dt>Keeps word for word</dt>
          <dd>the last {chars(checkpoints.tail_chars)}</dd>
          <dt>Summary limit</dt>
          <dd>{chars(checkpoints.summary_chars)}</dd>
          <dt>New channels start in</dt>
          <dd>{checkpoints.default_mode === "cli" ? "Automatic summaries" : "Deferred"}</dd>
        </dl>
        <p className="fv-hint">These limits come from your config file. Each channel picks its own mode from the bookmark button in its header.</p>
      </section>
    </>
  );
}

function chars(count: number): string {
  return `${count.toLocaleString("en-US")} characters`;
}

function SummarizerCard({ harness, selected, disabled, onSelect }: {
  harness: Harness & { harness: SummarizerHarness };
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const detail = !harness.found ? "not found on this computer" : harness.version ?? harness.path ?? "found on this computer";
  const badge = cliState(harness);
  return (
    <button type="button" role="radio" aria-checked={selected} disabled={disabled}
      className={`cli-card${selected ? " is-selected" : ""}`} onClick={onSelect} title={harness.error ?? detail}>
      <span className="fv-radio" data-checked={selected} />
      <span className="cli-icon"><ProviderLogo harness={harness.harness} /></span>
      <span className="cli-text">
        <span className="cli-name">{harnessTitle(harness.harness)}</span>
        <span className="cli-detail">{detail}</span>
      </span>
      <span className={`fv-chip ${badge.tone}`}>{badge.text}</span>
    </button>
  );
}

function ConnectionSettings() {
  const [open, setOpen] = useState(false);
  const remote = isRemoteConnection();
  return (
    <>
      <dl className="settings-facts">
        <dt>Workspace</dt>
        <dd>{remote ? "Paired with another computer" : "Running on this computer"}</dd>
        <dt>Address</dt>
        <dd>{backendUrl()}</dd>
      </dl>
      <div>
        <button type="button" className="fv-btn" onClick={() => setOpen(true)}>
          <Link /> {remote ? "Change workspace" : "Connect to a workspace"}
        </button>
      </div>
      <p className="fv-hint">Pair this app with a workspace running on another computer by scanning or pasting its pairing code.</p>
      <ConnectionDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

