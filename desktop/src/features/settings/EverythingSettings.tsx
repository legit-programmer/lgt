import { useQuery } from "@tanstack/react-query";
import { Check, Hash, MessageCircle } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import type { Agent, EverythingRuntime, EverythingState, Harness } from "../../api/types";
import { ProviderLogo } from "../../components/ProviderLogo";
import { Select, agentOption, type SelectOption } from "../../components/Select";
import { StatusBadge } from "../../components/Status";
import { activeAgents, cliTitle, harnessTitle } from "../../lib/agents";
import { relativeTime } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { ALIAS } from "../everything/EverythingPanel";
import { RepeatingWork } from "../everything/RepeatingWork";

const SAME = "agent";
const PROVIDER_DEFAULT = "default";
const INTERVALS = [15, 30, 60, 120, 240];

function interval(minutes: number): string {
  if (minutes % 60) return `${minutes} minutes`;
  return minutes === 60 ? "hour" : `${minutes / 60} hours`;
}

/** Settings → Everything: who answers, on which CLI and model, with which channels, and how often it checks on its work. */
export function EverythingSettings() {
  const state = useWorkspace((s) => s.everything);
  const navigate = useUi((s) => s.navigate);
  if (!state) return <p className="fv-meta" role="status">Loading…</p>;
  if (!state.channel_id) {
    return (
      <>
        <p className="settings-lede">Everything is one chat for all your channels. Set it up first, then change it here any time.</p>
        <div><button type="button" className="fv-btn fv-btn--primary" onClick={() => navigate({ kind: "everything" })}>Set up Everything</button></div>
      </>
    );
  }
  return <Configured state={state} channelId={state.channel_id} />;
}

function Configured({ state, channelId }: { state: EverythingState; channelId: string }) {
  const openChannel = useUi((s) => s.openChannel);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The `everything` frame shows what the server saved, here and on other devices.
  const save = async (action: () => Promise<unknown>) => {
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save this change.");
    } finally {
      setSaving(false);
    }
  };
  const section = { state, saving, save };
  return (
    <div className="everything-settings">
      <p className="settings-lede">Changes apply from the next reply. The conversation and work already handed out stay as they are.</p>
      {error ? <p className="fv-error-text" role="alert">{error}</p> : null}
      <Identity {...section} />
      {state.check_ups ? (
        <>
          <Runtime {...section} />
          <CheckUps {...section} checkUps={state.check_ups} />
        </>
      ) : <p className="fv-hint" role="alert">This backend is older than the app. Quit Lgt and start it again to choose a backend, a model and check-ups.</p>}
      {state.schedules ? (
        <section className="settings-group" aria-labelledby="settings-everything-repeating">
          <h3 className="fv-label" id="settings-everything-repeating">Repeating work</h3>
          <RepeatingWork schedules={state.schedules} />
        </section>
      ) : null}
      <Channels {...section} />
      <div><button type="button" className="fv-btn" onClick={() => openChannel(channelId)}><MessageCircle /> Open Everything</button></div>
    </div>
  );
}

interface SectionProps {
  state: EverythingState;
  saving: boolean;
  save: (action: () => Promise<unknown>) => Promise<void>;
}

function Identity({ state, saving, save }: SectionProps) {
  const agents = activeAgents(useWorkspace((s) => s.agents));
  const [alias, setAlias] = useState(state.alias);
  useEffect(() => setAlias(state.alias), [state.alias]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(() => api.updateEverything({ alias }));
  };
  return (
    <section className="settings-group" aria-labelledby="settings-everything-who">
      <h3 className="fv-label" id="settings-everything-who">Who answers</h3>
      <div className="fv-field">
        <label htmlFor="settings-everything-agent">Agent</label>
        <Select id="settings-everything-agent" label="Agent" value={state.agent_id ?? ""} placeholder="Choose an agent" disabled={saving}
          options={agents.map(agentOption)} onChange={(agent_id) => void save(() => api.updateEverything({ agent_id }))} />
        <span className="fv-hint">Its system prompt sets the tone. Here it only chats and hands out work; it never edits files.</span>
      </div>
      <form className="fv-field" onSubmit={submit}>
        <label htmlFor="settings-everything-alias">Alias</label>
        <div className="settings-inline">
          <input id="settings-everything-alias" className="fv-input" value={alias} autoCapitalize="none" spellCheck={false}
            onChange={(event) => setAlias(event.target.value.replace(/^@/, ""))} />
          <button className="fv-btn" disabled={saving || alias === state.alias || !ALIAS.test(alias)}>Save</button>
        </div>
        <span className="fv-hint">Write @{state.alias} in any channel or direct message to reach it.</span>
      </form>
    </section>
  );
}

function defaultRuntime(harness: Harness): EverythingRuntime | null {
  const model = harness.models.find((item) => item.default) ?? harness.models[0];
  return model ? { harness: harness.harness, model: model.id, reasoning_effort: null } : null;
}

function Runtime({ state, saving, save }: SectionProps) {
  const agent: Agent | undefined = useWorkspace((s) => (state.agent_id ? s.agents[state.agent_id] : undefined));
  const harnesses = useQuery({ queryKey: ["harnesses"], queryFn: api.harnesses });
  const runtime = state.runtime ?? null;
  const catalog = harnesses.data ?? [];
  const usable = catalog.filter((item) => item.harness !== "custom" && item.found && item.models.length);
  const current = catalog.find((item) => item.harness === runtime?.harness);
  const model = current?.models.find((item) => item.id === runtime?.model);
  const choose = (next: EverythingRuntime | null) => void save(() => api.updateEverything({ runtime: next }));

  const backends: SelectOption[] = [
    { value: SAME, label: "Same as the agent", detail: agent ? cliTitle(agent, harnesses.data) : undefined },
    ...usable.map((item) => ({ value: item.harness, label: harnessTitle(item.harness), icon: <ProviderLogo harness={item.harness} /> })),
  ];
  // A CLI that has gone missing still shows as the choice, so it can be replaced.
  if (runtime && !usable.some((item) => item.harness === runtime.harness)) {
    backends.push({ value: runtime.harness, label: harnessTitle(runtime.harness), detail: harnesses.data ? "not found on this computer" : undefined });
  }
  const pickBackend = (value: string) => {
    if (value === SAME) return choose(null);
    const next = usable.find((item) => item.harness === value);
    const fallback = next && defaultRuntime(next);
    if (fallback) choose(fallback);
  };

  return (
    <section className="settings-group" aria-labelledby="settings-everything-runtime">
      <h3 className="fv-label" id="settings-everything-runtime">Backend and model</h3>
      <div className="fv-field">
        <label htmlFor="settings-everything-backend">Backend</label>
        <Select id="settings-everything-backend" label="Backend" value={runtime?.harness ?? SAME} placeholder="Choose a backend"
          disabled={saving || harnesses.isLoading} options={backends} onChange={pickBackend} />
        <span className="fv-hint">
          {runtime ? `Only for Everything. ${agent?.handle ?? "The agent"} keeps its own backend and model everywhere else.`
            : "Pick another one to give Everything its own backend and model. The agent itself doesn't change."}
        </span>
      </div>
      {runtime ? (
        <>
          <div className="fv-field">
            <label htmlFor="settings-everything-model">Model</label>
            <Select id="settings-everything-model" label="Model" value={runtime.model} placeholder={runtime.model} disabled={saving}
              options={(current?.models ?? []).map((item) => ({ value: item.id, label: item.label }))}
              onChange={(id) => choose({ ...runtime, model: id, reasoning_effort: null })} />
            {current && !model ? <span className="fv-error-text">{harnessTitle(runtime.harness)} no longer offers {runtime.model}. Choose another model.</span>
              : model?.description ? <span className="fv-hint">{model.description}</span> : null}
          </div>
          {model?.reasoning_modes?.length ? (
            <div className="fv-field">
              <label htmlFor="settings-everything-reasoning">Reasoning</label>
              <Select id="settings-everything-reasoning" label="Reasoning" value={runtime.reasoning_effort ?? PROVIDER_DEFAULT} placeholder="Provider default"
                disabled={saving} options={[{ value: PROVIDER_DEFAULT, label: "Provider default" },
                  ...model.reasoning_modes.map((mode) => ({ value: mode.id, label: mode.label }))]}
                onChange={(id) => choose({ ...runtime, reasoning_effort: id === PROVIDER_DEFAULT ? null : id })} />
            </div>
          ) : null}
        </>
      ) : null}
      {harnesses.isError ? <span className="fv-error-text">Could not look for CLIs on this machine.</span> : null}
    </section>
  );
}

function CheckUps({ saving, save, checkUps }: SectionProps & { checkUps: NonNullable<EverythingState["check_ups"]> }) {
  const now = useNow(30_000);
  const { enabled, every_minutes: every, last_at: last, running } = checkUps;
  const change = (next: { enabled?: boolean; every_minutes?: number }) =>
    void save(() => api.updateEverything({ check_ups: { enabled, every_minutes: every, ...next } }));
  const options = [...new Set([...INTERVALS, every])].sort((a, b) => a - b);
  return (
    <section className="settings-group" aria-labelledby="settings-everything-checks">
      <h3 className="fv-label" id="settings-everything-checks">Check-ups</h3>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="fv-field-label" id="settings-everything-check-ups">Look after work by itself</span>
          <span className="fv-hint">
            Everything looks at work it handed out when a thread has news, goes quiet, or it planned to look. It writes to you only when there's something you'd want to know.
          </span>
        </div>
        <button type="button" role="switch" className="fv-switch" aria-checked={enabled} aria-labelledby="settings-everything-check-ups"
          disabled={saving} onClick={() => change({ enabled: !enabled })} />
      </div>
      {enabled ? (
        <div className="fv-field">
          <label htmlFor="settings-everything-interval">At most once every</label>
          <Select id="settings-everything-interval" label="At most once every" value={String(every)} placeholder={interval(every)} disabled={saving}
            options={options.map((minutes) => ({ value: String(minutes), label: interval(minutes) }))}
            onChange={(value) => change({ every_minutes: Number(value) })} />
          <span className="fv-hint">Each look costs about one reply. None happen while no work is open and no look is planned.</span>
        </div>
      ) : <p className="fv-hint">Everything still tells you when work finishes, fails or needs you.</p>}
      {running ? <StatusBadge state="working" label="Checking on work" plain />
        : last ? <span className="fv-meta">Last looked {relativeTime(last, now)}</span> : null}
    </section>
  );
}

function Channels({ state, saving, save }: SectionProps) {
  const channels = useWorkspace((s) => s.channels);
  const connected = new Set(state.channels.map((item) => item.channel_id));
  const listed = Object.values(channels)
    .filter((channel) => connected.has(channel.channel_id) || (channel.kind === "channel" && !channel.everything && !channel.archived_at))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section className="settings-group" aria-labelledby="settings-everything-channels">
      <h3 className="fv-label" id="settings-everything-channels">Channels it can use</h3>
      {listed.length ? (
        <div className="pick-list settings-channels" role="group" aria-labelledby="settings-everything-channels">
          {listed.map(({ channel_id: id, name }) => {
            const on = connected.has(id);
            return (
              <button type="button" key={id} className="pick-row" aria-pressed={on} disabled={saving}
                onClick={() => void save(() => (on ? api.disconnectEverything(id) : api.connectEverything(id)))}>
                <span className="fv-check" data-checked={on}>{on ? <Check size={12} strokeWidth={3} /> : null}</span>
                <span className="channel-tile" aria-hidden="true"><Hash /></span>
                <span className="fv-select-label">{name}</span>
              </button>
            );
          })}
        </div>
      ) : <p className="fv-meta">You have no channels yet. Everything can suggest one when you ask for something.</p>}
      <p className="fv-hint">It can read these channels and their threads, and hand work to their agents. Adding one also writes a short summary with your checkpoint model.</p>
    </section>
  );
}
