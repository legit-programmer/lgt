import { Check, Clock, Square } from "lucide-react";
import type { AgentStatus, RunStatus } from "../api/types";
import { useNow } from "../lib/useNow";
import { clock } from "../lib/format";

type State = AgentStatus["state"] | "success" | "stopped";

/** The state a run's status shows as. Every screen gets its glyph and word from here. */
export function runState(status: RunStatus): State {
  switch (status) {
    case "queued": return "queued";
    case "failed": return "failed";
    case "completed": return "done";
    case "cancelled": return "stopped";
    default: return "working";
  }
}

export function WorkingDots() {
  return (
    <span className="fv-working-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/** The avatar-corner dot: ring idle, dots working, square failed, clock queued, check done, amber disc needs you. */
export function StatusDot({ state }: { state: State }) {
  if (state === "working") {
    return <span className="fv-dot fv-dot--working"><WorkingDots /></span>;
  }
  if (state === "queued") {
    return <span className="fv-dot fv-dot--queued"><Clock size={9} strokeWidth={2.5} /></span>;
  }
  if (state === "failed") return <span className="fv-dot fv-dot--failed" />;
  if (state === "needs_you") return <span className="fv-dot fv-dot--needs-you" />;
  if (state === "done" || state === "success") return <span className="fv-dot fv-dot--done"><Check size={10} strokeWidth={3} /></span>;
  return <span className="fv-dot fv-dot--idle" />;
}

/** Elapsed time since an ISO timestamp, ticking every second. */
export function Elapsed({ since }: { since: string | null | undefined }) {
  const now = useNow(1000);
  if (!since) return <>0:00</>;
  return <>{clock(now - new Date(since).getTime())}</>;
}

interface StatusBadgeProps {
  state: State;
  since?: string | null;
  label?: string;
  plain?: boolean;
}

/** Glyph + word (+ live clock) for a status. Never colour alone. */
export function StatusBadge({ state, since, label, plain }: StatusBadgeProps) {
  const className = `fv-status fv-status--${state}${plain ? " fv-status--plain" : ""}`;
  if (state === "working") {
    return (
      <span className={className}>
        <WorkingDots />
        <span className="fv-status-text">{label ?? "working"} {since !== undefined ? <Elapsed since={since} /> : null}</span>
      </span>
    );
  }
  if (state === "queued") {
    return <span className={className}><Clock />{label ?? "queued"}</span>;
  }
  if (state === "failed") {
    return <span className={className}><span className="fv-dot fv-dot--failed" style={{ boxShadow: "none", background: "transparent" }} />{label ?? "failed"}</span>;
  }
  if (state === "needs_you") {
    return <span className={className}><span className="fv-dot fv-dot--needs-you" style={{ boxShadow: "none", background: "transparent" }} />{label ?? "needs you"}</span>;
  }
  if (state === "done" || state === "success") {
    return <span className={className}><Check />{label ?? "done"}</span>;
  }
  if (state === "stopped") {
    return <span className={className}><Square />{label ?? "stopped"}</span>;
  }
  return <span className={className}><span className="fv-dot fv-dot--idle" style={{ boxShadow: "none", background: "transparent" }} />{label ?? "idle"}</span>;
}
