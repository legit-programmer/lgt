import { ChevronRight, Hash } from "lucide-react";
import { useRef, useState } from "react";
import type { Agent, EverythingTaskPayload } from "../../api/types";
import { StatusBadge } from "../../components/Status";
import { taskView } from "../../lib/everything";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";

/** Touch screens can't hover, so a first tap shows the details there and a second opens the channel. */
const hovers = () => typeof window.matchMedia !== "function" || !window.matchMedia("(hover: none)").matches;

/**
 * One piece of delegated work, as a capsule under the message that started it. It grows over what
 * follows, without moving it, to say what the work is. Opens its channel beside the chat.
 */
export function TaskChip({ task, agents, onOpen }: {
  task: EverythingTaskPayload; agents: Record<string, Agent>; onOpen: (channelId: string, anchorSeq?: number) => void;
}) {
  const live = useWorkspace((s) => s.everything?.tasks.find((item) => item.task_id === task.task_id));
  const name = useWorkspace((s) => s.channels[task.channel_id]?.name ?? task.channel_name);
  const open = useUi((s) => s.detailOpen && s.detailTab === "channel" && s.sideChannel?.channelId === task.channel_id);
  const [grown, setGrown] = useState(false);
  const details = useRef<HTMLSpanElement>(null);
  const view = taskView(task, live);
  const handles = view.agentIds.map((id) => agents[id]?.handle).filter(Boolean).join(", ");
  const active = view.state === "working" || view.state === "queued";
  const grow = () => {
    const card = details.current;
    const group = card?.closest(".chat-tasks");
    // Beside others the card opens under the last row and slides back inside the right edge, so it covers none of them.
    if (card && group) {
      const own = card.parentElement!.getBoundingClientRect();
      const past = own.left + card.offsetWidth - group.getBoundingClientRect().right;
      card.style.setProperty("--shift", `${Math.max(0, Math.ceil(past))}px`);
      card.style.setProperty("--drop", `${group.lastElementChild!.getBoundingClientRect().bottom - own.bottom}px`);
    }
    setGrown(true);
  };
  const press = () => {
    if (!grown && !hovers()) return grow();
    setGrown(false);
    // Work in progress opens at the newest message; finished work at the request, with the result below it.
    onOpen(task.channel_id, active ? undefined : task.message_seq ?? undefined);
  };
  return (
    <div className="chat-task-slot">
      <button type="button" className={`chat-task${open ? " is-open" : ""}${grown ? " is-grown" : ""}`} aria-expanded={open}
        aria-label={`${task.title}, in #${name}, ${view.label}${handles ? ` by ${handles}` : ""}. Open channel`}
        onClick={press} onPointerEnter={(event) => { if (event.pointerType !== "touch") grow(); }}
        onPointerLeave={(event) => { if (event.pointerType !== "touch") setGrown(false); }}
        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) grow(); }} onBlur={() => setGrown(false)}>
        <span className="chat-task-head">
          <Hash aria-hidden="true" />
          <span className="chat-task-channel">{name}</span>
          <StatusBadge state={view.state} label={view.label} plain />
        </span>
        <span ref={details} className="chat-task-more"><span><span className="chat-task-details">
          <span className="chat-task-title">{task.title}</span>
          {view.state === "failed" ? <span className="chat-task-line fv-error-text">{view.detail}</span> : null}
          <span className="chat-task-foot">
            <span className="chat-task-line">{[handles, view.state === "failed" ? null : view.detail].filter(Boolean).join(" · ")}</span>
            <span className="chat-task-go">Open <ChevronRight aria-hidden="true" /></span>
          </span>
        </span></span></span>
      </button>
    </div>
  );
}
