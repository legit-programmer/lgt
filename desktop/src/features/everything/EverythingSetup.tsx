import { Check, Hash } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { AgentAvatar } from "../../components/Avatar";
import { EverythingMark } from "../../components/EverythingMark";
import { TopBarSlot } from "../../components/TopBar";
import { activeAgents, hueStyle } from "../../lib/agents";
import { plainText } from "../../lib/format";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { ALIAS } from "./EverythingPanel";
import "./Everything.css";

export function EverythingSetup() {
  const agents = activeAgents(useWorkspace((s) => s.agents));
  const channelsById = useWorkspace((s) => s.channels);
  const everything = useWorkspace((s) => s.everything);
  const openChannel = useUi((s) => s.openChannel);
  const navigate = useUi((s) => s.navigate);
  const [agentId, setAgentId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [alias, setAlias] = useState(everything?.alias ?? "chief");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const channels = Object.values(channelsById)
    .filter((channel) => channel.kind === "channel" && !channel.everything && !channel.archived_at)
    .sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at));

  // Set up already (here or on another device): the conversation replaces this page.
  const channelId = everything?.channel_id;
  useEffect(() => {
    if (channelId && channelsById[channelId]) openChannel(channelId, undefined, { replace: true });
  }, [channelId, channelsById, openChannel]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const state = await api.setupEverything({ agent_id: agentId, channel_ids: selected, alias });
      await useWorkspace.getState().refreshSummaries();
      if (state.channel_id) openChannel(state.channel_id, undefined, { replace: true });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSaving(false);
    }
  };

  return (
    <form className="form-screen fv-pane-glass" onSubmit={submit}>
      <TopBarSlot target="title"><h1 className="topbar-heading">Everything</h1></TopBarSlot>
      <div className="form-scroll">
        <div className="everything-setup">
          <header className="everything-setup-head">
            <EverythingMark size="lg" />
            <h2>One chat for all your channels</h2>
            <p>Say what you need. Everything finds the right channel, hands the work to its agents, and texts you when it's done.</p>
          </header>
          <div className="fv-field">
            <span className="fv-field-label" id="everything-agents">Who should answer?</span>
            <span className="fv-hint">The agent lends its CLI and model. It only chats and delegates here; it never edits files.</span>
            {agents.length ? (
              <div className="pick-list" role="radiogroup" aria-labelledby="everything-agents">
                {agents.map((agent) => (
                  <button type="button" key={agent.agent_id} className="pick-row" role="radio" aria-checked={agentId === agent.agent_id}
                    onClick={() => setAgentId(agent.agent_id)}>
                    <span className="fv-radio" data-checked={agentId === agent.agent_id} />
                    <AgentAvatar agent={agent} />
                    <span className="fv-name" style={hueStyle(agent)}>{agent.handle}</span>
                    <span className="fv-meta pick-row-detail">{agent.description}</span>
                  </button>
                ))}
              </div>
            ) : <button type="button" className="fv-btn" onClick={() => navigate({ kind: "agent-new", returnTo: { kind: "everything" } })}>Create an agent first</button>}
          </div>
          <div className="fv-field">
            <span className="fv-field-label">Which channels can it use?</span>
            <span className="fv-hint">Lgt writes a short summary of each one with your summarizer model. You can change this any time.</span>
            {channels.length ? (
              <div className="pick-list" role="group" aria-label="Channels">
                {channels.map((channel) => {
                  const checked = selected.includes(channel.channel_id);
                  return (
                    <button type="button" key={channel.channel_id} className="pick-row" aria-pressed={checked}
                      onClick={() => setSelected(checked ? selected.filter((id) => id !== channel.channel_id) : [...selected, channel.channel_id])}>
                      <span className="fv-check" data-checked={checked}>{checked ? <Check size={12} strokeWidth={3} /> : null}</span>
                      <span className="channel-tile" aria-hidden="true"><Hash /></span>
                      <span>{channel.name}</span>
                      <span className="fv-meta pick-row-detail">{plainText(channel.preview?.text_excerpt ?? "")}</span>
                    </button>
                  );
                })}
              </div>
            ) : <p className="fv-meta">You have no channels yet. Everything can suggest one when you ask for something.</p>}
          </div>
          <div className="fv-field">
            <label htmlFor="everything-setup-alias">Alias</label>
            <input id="everything-setup-alias" className="fv-input everything-alias" value={alias}
              onChange={(event) => setAlias(event.target.value.replace(/^@/, ""))} />
            <span className="fv-hint">Write @{alias || "chief"} in any channel or DM to reach Everything. It replies in its own chat.</span>
          </div>
          {error ? <p className="fv-error-text" role="alert">{error}</p> : null}
          <div><button className="fv-btn fv-btn--primary" disabled={saving || !agentId || !ALIAS.test(alias)}>{saving ? "Setting up…" : "Start chatting"}</button></div>
        </div>
      </div>
    </form>
  );
}
