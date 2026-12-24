import { ChevronRight, Hash } from "lucide-react";
import type { Agent, EverythingTaskPayload } from "../../api/types";
import { StatusBadge } from "../../components/Status";
import { taskView } from "../../lib/everything";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";

/** One piece of delegated work under the message that started it. Opens its channel beside the chat. */
export function TaskChip({ task, agents, onOpen }: {
  task: EverythingTaskPayload; agents: Record<string, Agent>; onOpen: (channelId: string, anchorSeq?: number) => void;
}) {
  const live = useWorkspace((s) => s.everything?.tasks.find((item) => item.task_id === task.task_id));
  const name = useWorkspace((s) => s.channels[task.channel_id]?.name ?? task.channel_name);
  const open = useUi((s) => s.detailOpen && s.detailTab === "channel" && s.sideChannel?.channelId === task.channel_id);
  const view = taskView(task, live);
  const handles = view.agentIds.map((id) => agents[id]?.handle).filter(Boolean).join(", ");
  const active = view.state === "working" || view.state === "queued";
  // Work in progress opens at the newest message; finished work at the request, with the result below it.
  return (
    <button type="button" className={`chat-task${open ? " is-open" : ""}`} aria-expanded={open}
      aria-label={`${task.title}, in #${name}, ${view.label}${handles ? ` by ${handles}` : ""}. Open channel`}
      onClick={() => onOpen(task.channel_id, active ? undefined : task.message_seq ?? undefined)}>
      <span className="chat-task-head">
        <Hash aria-hidden="true" />
        <span className="chat-task-channel">{name}</span>
        <StatusBadge state={view.state} label={view.label} plain />
        <ChevronRight className="chat-task-chevron" aria-hidden="true" />
      </span>
      <span className="chat-task-line">{task.title}</span>
      {view.state === "failed" ? <span className="chat-task-line fv-error-text">{view.detail}</span>
        : <span className="chat-task-line fv-meta">{[handles, view.detail].filter(Boolean).join(" · ")}</span>}
    </button>
  );
}
