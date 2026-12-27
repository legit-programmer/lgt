import { useQuery } from "@tanstack/react-query";
import { Ban, Bot, Check, ChevronDown, ChevronRight, Folder, Hash } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import type { Agent, EverythingNewAgent, EverythingProposal, EverythingResponsePayload } from "../../api/types";
import { AgentAvatar } from "../../components/Avatar";
import { ProviderLogo } from "../../components/ProviderLogo";
import { AddMenu, Select, agentOption } from "../../components/Select";
import { activeAgents, cliTitle, harnessTitle, hueStyle } from "../../lib/agents";
import { pickFolder } from "../../lib/folder";

interface ProposalCardProps {
  seq: number;
  proposal: EverythingProposal;
  agents: Record<string, Agent>;
  response: EverythingResponsePayload | undefined;
  onOpenChannel: (channelId: string, anchorSeq?: number) => void;
}

/** A channel or agent Everything suggests. Nothing exists until the person creates it, with any edits they make here. */
export function ProposalCard({ seq, proposal, agents, response, onOpenChannel }: ProposalCardProps) {
  const isChannel = proposal.kind === "channel";
  if (response) {
    const approved = response.decision === "approved";
    const channelId = response.channel_id;
    return (
      <div className="chat-card chat-card--done">
        <p className="chat-card-title">{isChannel ? `#${proposal.name}` : `@${proposal.name}`}</p>
        <div className="chat-card-foot">
          <span className={`fv-status fv-status--plain fv-status--${approved ? "success" : "idle"}`}>
            {approved ? <Check /> : <Ban />} {approved ? "Created" : "Not created"}
          </span>
          {approved && channelId ? (
            <button className="fv-btn fv-btn--sm" onClick={() => onOpenChannel(channelId)}>Open channel</button>
          ) : null}
        </div>
      </div>
    );
  }
  return <ProposalForm seq={seq} proposal={proposal} agents={agents} />;
}

function ProposalForm({ seq, proposal, agents }: Pick<ProposalCardProps, "seq" | "proposal" | "agents">) {
  const isChannel = proposal.kind === "channel";
  const [name, setName] = useState(proposal.name);
  const [memberIds, setMemberIds] = useState(proposal.agent_ids);
  const [shownIds, setShownIds] = useState(proposal.agent_ids);
  const [drafts, setDrafts] = useState(() => proposal.new_agents.map((agent) => ({ agent, included: true })));
  const [primary, setPrimary] = useState((proposal.primary ?? "").replace(/^@/, ""));
  const [cwd, setCwd] = useState(proposal.cwd ?? "");
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const included = drafts.filter((draft) => draft.included).map((draft) => draft.agent);
  const handles = [...memberIds.map((id) => agents[id]?.handle).filter((handle): handle is string => !!handle),
    ...included.map((agent) => agent.handle)];
  const leads = [...memberIds.flatMap((id) => (agents[id] ? [{ ...agentOption(agents[id]), value: agents[id].handle }] : [])),
    ...included.map((agent) => ({ value: agent.handle, label: agent.handle, detail: "New" }))];
  const others = activeAgents(agents).filter((agent) => !shownIds.includes(agent.agent_id));
  const lead = handles.find((handle) => handle.toLowerCase() === primary.toLowerCase()) ?? "";
  const complete = included.every((agent) => agent.handle.trim() && agent.name.trim() && agent.model);
  const canApprove = busy === null && complete && (isChannel ? !!name.trim() && !!lead : included.length === 1);

  const changeDraft = (index: number, patch: Partial<EverythingNewAgent>) => {
    const previous = drafts[index].agent.handle;
    if (patch.handle !== undefined && previous === lead) setPrimary(patch.handle);
    setDrafts(drafts.map((draft, at) => (at === index ? { ...draft, agent: { ...draft.agent, ...patch } } : draft)));
  };
  // The card changes when the server logs the decision.
  const decide = async (decision: "approve" | "decline") => {
    setBusy(decision);
    setError(null);
    try {
      if (decision === "decline") await api.declineProposal(seq, proposal.proposal_id);
      else {
        await api.approveProposal(seq, proposal.proposal_id, {
          new_agents: included, cwd: cwd.trim(),
          ...(isChannel ? { name: name.trim().replace(/^#/, ""), agent_ids: memberIds, primary: lead } : {}),
        });
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };
  const browse = async () => {
    const picked = await pickFolder("Working directory", cwd || null);
    if (picked) setCwd(picked);
  };
  const id = `proposal-${seq}-${proposal.proposal_id}`;

  return (
    <div className="chat-card chat-proposal" role="group" aria-label={`Suggested ${proposal.kind}: ${proposal.name}`}>
      <div className="chat-card-head">
        <span className="channel-tile" aria-hidden="true">{isChannel ? <Hash /> : <Bot />}</span>
        <span className="fv-label">{isChannel ? "New channel" : proposal.channel_name ? `New agent for ${proposal.channel_name}` : "New agent"}</span>
      </div>
      <p className="chat-card-reason">{proposal.reason}</p>
      {isChannel ? (
        <div className="fv-field">
          <label htmlFor={`${id}-name`}>Name</label>
          <input id={`${id}-name`} className="fv-input" value={name} onChange={(event) => setName(event.target.value)} />
        </div>
      ) : null}
      <div className="fv-field">
        {isChannel ? <span className="fv-field-label">Agents</span> : null}
        <div className="chat-agents">
          {shownIds.map((agentId) => {
            const agent = agents[agentId];
            const checked = memberIds.includes(agentId);
            return agent ? (
              <button type="button" key={agentId} className="pick-row" aria-pressed={checked}
                onClick={() => setMemberIds(checked ? memberIds.filter((item) => item !== agentId) : [...memberIds, agentId])}>
                <span className="fv-check" data-checked={checked}>{checked ? <Check size={12} strokeWidth={3} /> : null}</span>
                <AgentAvatar agent={agent} />
                <span className="fv-name" style={hueStyle(agent)}>{agent.handle}</span>
                <span className="fv-meta pick-row-detail">{agent.description}</span>
              </button>
            ) : null;
          })}
          {drafts.map((draft, index) => (
            <DraftAgent key={index} id={`${id}-agent-${index}`} agent={draft.agent} included={draft.included} optional={isChannel}
              onInclude={(value) => setDrafts(drafts.map((item, at) => (at === index ? { ...item, included: value } : item)))}
              onChange={(patch) => changeDraft(index, patch)} />
          ))}
        </div>
        {isChannel && others.length ? (
          <AddMenu label="Add another agent" options={others.map(agentOption)} onAdd={(agentId) => {
            setShownIds([...shownIds, agentId]);
            setMemberIds([...memberIds, agentId]);
          }} />
        ) : null}
      </div>
      {isChannel ? (
        <div className="fv-field">
          <label htmlFor={`${id}-primary`}>Primary agent</label>
          <Select id={`${id}-primary`} label="Primary agent" value={lead} placeholder="Choose who leads this channel"
            options={leads} onChange={setPrimary} />
        </div>
      ) : null}
      <div className="fv-field">
        <label htmlFor={`${id}-cwd`}>Working directory</label>
        <div className="path-row">
          <input id={`${id}-cwd`} className="fv-input fv-input--mono" value={cwd} onChange={(event) => setCwd(event.target.value)}
            placeholder={isChannel ? "A managed directory is created for you" : "Not set"} />
          <button type="button" className="fv-btn" onClick={browse}><Folder /> Browse…</button>
        </div>
      </div>
      {proposal.first_task ? (
        <details className="chat-card-more">
          <summary>Once created, it starts on: <strong>{proposal.first_task.title}</strong></summary>
          <p>{proposal.first_task.prompt}</p>
        </details>
      ) : null}
      {error ? <p className="fv-error-text" role="alert">{error}</p> : null}
      <div className="chat-card-foot">
        <button type="button" className="fv-btn fv-btn--primary" disabled={!canApprove} onClick={() => void decide("approve")}>
          {busy === "approve" ? "Creating…" : isChannel ? "Create channel" : "Create agent"}
        </button>
        <button type="button" className="fv-btn fv-btn--ghost" disabled={busy !== null} onClick={() => void decide("decline")}>Not now</button>
      </div>
    </div>
  );
}

function DraftAgent({ id, agent, included, optional, onInclude, onChange }: {
  id: string; agent: EverythingNewAgent; included: boolean; optional: boolean;
  onInclude: (included: boolean) => void; onChange: (patch: Partial<EverythingNewAgent>) => void;
}) {
  const [open, setOpen] = useState(false);
  const harnesses = useQuery({ queryKey: ["harnesses"], queryFn: api.harnesses, enabled: open });
  const installed = (harnesses.data ?? []).filter((item) => item.found && item.harness !== "custom");
  const models = harnesses.data?.find((item) => item.harness === agent.harness)?.models ?? [];
  return (
    <div className="chat-draft">
      <div className="pick-row chat-draft-row">
        {optional ? (
          <button type="button" className="chat-draft-check" aria-pressed={included} aria-label={`Include ${agent.handle}`} onClick={() => onInclude(!included)}>
            <span className="fv-check" data-checked={included}>{included ? <Check size={12} strokeWidth={3} /> : null}</span>
          </button>
        ) : null}
        <span className="chat-draft-text">
          <span className="chat-draft-name"><strong>{agent.handle}</strong> <span className="fv-chip">New</span></span>
          <span className="fv-meta">{agent.description}</span>
          <span className="fv-meta">{cliTitle(agent)}</span>
        </span>
        <button type="button" className="fv-btn fv-btn--ghost fv-btn--sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown /> : <ChevronRight />} Edit
        </button>
      </div>
      {open ? (
        <div className="chat-draft-form" id={id}>
          <div className="fv-field">
            <label htmlFor={`${id}-handle`}>Handle</label>
            <input id={`${id}-handle`} className="fv-input" value={agent.handle} onChange={(event) => onChange({ handle: event.target.value.replace(/^@/, "") })} />
          </div>
          <div className="fv-field">
            <label htmlFor={`${id}-name`}>Name</label>
            <input id={`${id}-name`} className="fv-input" value={agent.name} onChange={(event) => onChange({ name: event.target.value })} />
          </div>
          <div className="fv-field">
            <label htmlFor={`${id}-harness`}>CLI</label>
            <Select id={`${id}-harness`} label="CLI" value={agent.harness} placeholder={harnessTitle(agent.harness)}
              options={installed.map((item) => ({ value: item.harness, label: harnessTitle(item.harness), icon: <ProviderLogo harness={item.harness} /> }))}
              onChange={(harness) => {
                const next = installed.find((item) => item.harness === harness);
                onChange({ harness, model: (next?.models.find((model) => model.default) ?? next?.models[0])?.id ?? "" });
              }} />
          </div>
          <div className="fv-field">
            <label htmlFor={`${id}-model`}>Model</label>
            <Select id={`${id}-model`} label="Model" value={agent.model} placeholder={agent.model || "Choose a model"}
              options={models.map((model) => ({ value: model.id, label: model.label }))} onChange={(model) => onChange({ model })} />
          </div>
          <div className="fv-field chat-draft-wide">
            <label htmlFor={`${id}-description`}>Description</label>
            <input id={`${id}-description`} className="fv-input" value={agent.description} onChange={(event) => onChange({ description: event.target.value })} />
          </div>
          <div className="fv-field chat-draft-wide">
            <label htmlFor={`${id}-prompt`}>Instructions</label>
            <textarea id={`${id}-prompt`} className="fv-textarea" value={agent.system_prompt} onChange={(event) => onChange({ system_prompt: event.target.value })} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
