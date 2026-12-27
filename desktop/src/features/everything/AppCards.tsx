import { Ban, Blocks, Check, CircleAlert, CircleHelp, Hash, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api } from "../../api/client";
import type { Agent, EverythingChange, EverythingHeldWork, EverythingLook, EverythingResponsePayload } from "../../api/types";
import { APP_LOGOS } from "../../assets/apps";
import { WorkingDots } from "../../components/Status";
import { fieldLabel, fieldText } from "../../lib/everything";

function AppLogo({ app }: { app: string }) {
  return APP_LOGOS[app] ? <img className="chat-app-logo" src={APP_LOGOS[app]} alt="" /> : <Blocks className="chat-app-logo" aria-hidden="true" />;
}

function Fields({ values }: { values: Record<string, unknown> }) {
  const fields = Object.entries(values);
  if (!fields.length) return null;
  return (
    <dl className="chat-fields">
      {fields.map(([name, value]) => (
        <div key={name}>
          <dt>{fieldLabel(name)}</dt>
          <dd>{fieldText(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Which connected apps Everything read for a message, and what it asked them. */
export function AppLooks({ looks }: { looks: EverythingLook[] }) {
  const apps = [...new Map(looks.map((look) => [look.app, look])).values()];
  return (
    <details className="chat-looks">
      <summary>
        {apps.map(({ app }) => <AppLogo key={app} app={app} />)}
        <span>Looked in {apps.map((look) => look.app_name).join(", ")}</span>
      </summary>
      <ul>
        {looks.map((look, index) => (
          <li key={index}>
            <strong>{look.app_name}: {look.action}</strong>
            <Fields values={look.arguments} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Approve and decline for a card. The card itself changes when the server logs the decision. */
function Decide({ seq, requestId, approve, busyText }: { seq: number; requestId: string; approve: string; busyText: string }) {
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (decision: "approve" | "decline") => {
    setBusy(decision);
    setError(null);
    try {
      await (decision === "approve" ? api.approveRequest(seq, requestId) : api.declineRequest(seq, requestId));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {error ? <p className="fv-error-text" role="alert">{error}</p> : null}
      <div className="chat-card-foot">
        <button type="button" className="fv-btn fv-btn--primary" disabled={busy !== null} onClick={() => void decide("approve")}>
          {busy === "approve" ? busyText : approve}
        </button>
        <button type="button" className="fv-btn fv-btn--ghost" disabled={busy !== null} onClick={() => void decide("decline")}>Not now</button>
      </div>
    </>
  );
}

const OUTCOMES: Record<EverythingResponsePayload["decision"], { tone: string; glyph: ReactNode; text: string }> = {
  approved: { tone: "working", glyph: <WorkingDots />, text: "Working on it" },
  done: { tone: "success", glyph: <Check />, text: "Done" },
  failed: { tone: "failed", glyph: <TriangleAlert />, text: "Not done" },
  unknown: { tone: "failed", glyph: <CircleHelp />, text: "May have been done" },
  declined: { tone: "idle", glyph: <Ban />, text: "Not done" },
};

/** One change in a connected app. It is made only if the person approves it, with exactly what the card shows. */
export function ChangeCard({ seq, change, response }: { seq: number; change: EverythingChange; response: EverythingResponsePayload | undefined }) {
  const head = (
    <div className="chat-card-head">
      <AppLogo app={change.app} />
      <span className="chat-card-title">{change.action}</span>
      <span className="fv-meta">{change.app_name}</span>
    </div>
  );
  if (response) {
    const { tone, glyph, text } = OUTCOMES[response.decision];
    return (
      <div className="chat-card chat-card--done">
        {head}
        <span className={`fv-status fv-status--plain fv-status--${tone}`} role="status">{glyph} {text}</span>
        {response.error ? <p className="chat-card-reason">{response.error}{response.decision === "unknown" ? ` Check in ${change.app_name} before you try again.` : ""}</p> : null}
        <details className="chat-card-more">
          <summary>{response.decision === "done" ? "What was done" : "What it was"}</summary>
          <Fields values={change.arguments} />
        </details>
      </div>
    );
  }
  return (
    <div className="chat-card" role="group" aria-label={`Approve in ${change.app_name}: ${change.action}`}>
      {head}
      <Fields values={change.arguments} />
      {change.deletes ? <p className="chat-card-warning"><CircleAlert aria-hidden="true" /> This deletes something, and it may not come back.</p> : null}
      <Decide seq={seq} requestId={change.request_id} approve="Approve" busyText="Approving…" />
    </div>
  );
}

/** Work Everything wants to hand over because of something it read in an app. The person starts it, seeing the whole briefing. */
export function HeldWorkCard({ seq, work, agents, response, onOpenChannel }: {
  seq: number; work: EverythingHeldWork; agents: Record<string, Agent>;
  response: EverythingResponsePayload | undefined; onOpenChannel: (channelId: string, anchorSeq?: number) => void;
}) {
  const handle = work.agent ? agents[work.agent]?.handle : undefined;
  const head = (
    <div className="chat-card-head">
      <span className="channel-tile" aria-hidden="true"><Hash /></span>
      <span className="chat-card-title">{work.title}</span>
      <span className="fv-meta">{work.channel_name}{handle ? ` · ${handle}` : ""}</span>
    </div>
  );
  if (response) {
    const started = response.decision === "approved";
    return (
      <div className="chat-card chat-card--done">
        {head}
        <div className="chat-card-foot">
          <span className={`fv-status fv-status--plain fv-status--${started ? "success" : "idle"}`}>
            {started ? <Check /> : <Ban />} {started ? "Started" : "Not started"}
          </span>
          {started ? <button type="button" className="fv-btn fv-btn--sm" onClick={() => onOpenChannel(work.channel)}>Open channel</button> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="chat-card" role="group" aria-label={`Start work: ${work.title}`}>
      {head}
      <p className="chat-card-reason">This comes from something Everything read in your apps, so it starts only if you say so.</p>
      <p className="chat-briefing">{work.prompt}</p>
      <Decide seq={seq} requestId={work.request_id} approve="Start" busyText="Starting…" />
    </div>
  );
}
