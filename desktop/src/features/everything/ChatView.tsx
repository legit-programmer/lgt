import { Check, CheckCheck, Pencil, Reply, RotateCcw, Settings2, Square, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { api } from "../../api/client";
import type { EverythingActivity, WorkspaceEvent } from "../../api/types";
import { Collapsible } from "../../components/Collapsible";
import { Markdown } from "../../components/Markdown";
import { WorkingDots } from "../../components/Status";
import { ACTIVITY_STEP_MS, activityLines, buildChat, responseKey, type BubbleItem, type Chat } from "../../lib/everything";
import { clockTime, dayTime } from "../../lib/format";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import { Attachments, type BlockContext } from "../channel/blocks";
import { ReplyQuoteView } from "../channel/ReplyQuote";
import { SaveMessageButton } from "../saved/SaveMessageButton";
import { AppLooks, ChangeCard, HeldWorkCard } from "./AppCards";
import { ProposalCard } from "./ProposalCard";
import { QuestionCard } from "./QuestionCard";
import { ScheduleNotes } from "./RepeatingWork";
import { TaskChip } from "./TaskChip";

const EMPTY_QUEUE: never[] = [];
const FAILED = { reply: "Couldn't reply", "check-up": "Couldn't check on work", "repeating work": "Couldn't do the repeating work" };

interface ChatViewProps {
  events: WorkspaceEvent[];
  ctx: BlockContext;
  activity: EverythingActivity | null;
  hasChannels: boolean;
  alias: string;
  /** The agent to edit when a reply fails; null when Everything's own settings decide how it runs. */
  agentId: string | null;
  onOpenChannel: (channelId: string, anchorSeq?: number) => void;
}

/** The conversation as text messages: the person on the right, Everything on the left. */
export function ChatView({ events, ctx, activity, hasChannels, alias, agentId, onOpenChannel }: ChatViewProps) {
  const queue = useWorkspace((s) => s.queues[ctx.channelId] ?? EMPTY_QUEUE);
  const chat = useMemo(() => buildChat(events, queue), [events, queue]);
  const navigate = useUi((s) => s.navigate);
  return (
    <>
      {chat.items.map((item) => {
        switch (item.type) {
          case "time":
            return <div key={item.key} className="chat-note">{dayTime(item.ts)}</div>;
          case "reset":
            return <div key={item.key} className="chat-note" role="separator"><RotateCcw /> Fresh start · {dayTime(item.ts)}</div>;
          case "stopped":
            return <div key={item.key} className="chat-note" data-seq={item.seq}><Square /> Reply stopped</div>;
          case "failed":
            return (
              <div key={item.key} className="chat-failed" role="alert" data-seq={item.seq}>
                <span className="fv-chip fv-chip--failed"><TriangleAlert /> {FAILED[item.during ?? "reply"]}</span>
                <p>{item.text}</p>
                {agentId ? (
                  <button className="fv-btn fv-btn--sm" onClick={() => navigate({ kind: "agent-edit", agentId,
                    returnTo: { kind: "channel", channelId: ctx.channelId } })}><Pencil /> Edit agent</button>
                ) : (
                  <button className="fv-btn fv-btn--sm" onClick={() => navigate({ kind: "settings", section: "everything" })}><Settings2 /> Change model</button>
                )}
              </div>
            );
          case "bubble":
            return <Bubble key={item.key} item={item} chat={chat} ctx={ctx} onOpenChannel={onOpenChannel} />;
        }
      })}
      {activity ? (
        <Typing key={`${activity.phase}:${activity.channel_name}`} lines={activityLines(activity, hasChannels)} alias={alias} />
      ) : null}
    </>
  );
}

/** The typing bubble. Its text moves on while one step takes long, and stops at the last line. */
export function Typing({ lines, alias }: { lines: string[]; alias: string }) {
  const [step, setStep] = useState(0);
  const last = lines.length - 1;
  useEffect(() => {
    if (step >= last) return;
    const timer = setTimeout(() => setStep(step + 1), ACTIVITY_STEP_MS);
    return () => clearTimeout(timer);
  }, [step, last]);
  return (
    <div className="chat-row chat-row--them is-first is-last" role="status">
      <div className="chat-bubble chat-typing">
        <WorkingDots />
        <span className="fv-sr-only">{alias}: </span>
        <span key={step} className="chat-typing-text">{lines[Math.min(step, last)]}…</span>
      </div>
    </div>
  );
}

function Bubble({ item, chat, ctx, onOpenChannel }: {
  item: BubbleItem; chat: Chat; ctx: BlockContext; onOpenChannel: ChatViewProps["onOpenChannel"];
}) {
  const [actionsOpen, setActionsOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const { event, side, actions } = item;
  const tasks = chat.tasks.get(item.seq) ?? [];
  const isMessage = event.kind === "message";
  // Touch screens have no hover: a tap on the bubble shows its actions.
  const toggle = (click: MouseEvent) => {
    if (!(click.target as Element).closest("a, button") && !window.getSelection()?.toString()) setActionsOpen((open) => !open);
  };
  const cancel = async () => {
    setCancelling(true);
    try {
      await api.cancelDelivery(ctx.channelId, item.seq);
    } catch (error) {
      reportError(error);
    } finally {
      setCancelling(false);
    }
  };
  const className = ["chat-row", `chat-row--${side}`, item.first && "is-first", item.last && "is-last", actionsOpen && "is-open"]
    .filter(Boolean).join(" ");
  return (
    <article className={className} data-seq={item.seq} data-message-seq={item.seq}
      aria-label={`${side === "me" ? "You" : "Everything"}, ${clockTime(event.ts)}`}>
      {item.via ? (
        <button className="chat-via" onClick={() => onOpenChannel(item.via!.channelId, item.via!.seq || undefined)}>
          You wrote this in {item.via.name}
        </button>
      ) : null}
      {item.text || event.payload.reply ? (
        <div className="chat-line">
          <div className="chat-bubble" onClick={toggle}>
            {event.payload.reply ? <ReplyQuoteView quote={event.payload.reply} displayName={ctx.displayName} /> : null}
            {side === "me"
              ? <Collapsible><Markdown text={item.text} handles={ctx.handles} agents={ctx.agents} /></Collapsible>
              : <Markdown text={item.text} handles={ctx.handles} agents={ctx.agents} />}
          </div>
          {isMessage ? (
            <div className="chat-actions">
              <button className="fv-icon-btn fv-icon-btn--sm" title="Reply" aria-label={`Reply to message #${item.seq}`}
                onClick={() => { setActionsOpen(false); ctx.onReply(item.seq); }}><Reply /></button>
              <SaveMessageButton channelId={ctx.channelId} seq={item.seq} />
              <span className="fv-meta">{clockTime(event.ts)}{item.edited ? " · edited" : ""}</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <Attachments items={item.attachments} />
      {actions?.apps?.length ? <AppLooks looks={actions.apps} /> : null}
      {actions?.changes?.map((change) => (
        <ChangeCard key={change.request_id} seq={item.seq} change={change} response={chat.responses.get(responseKey(item.seq, change.request_id))} />
      ))}
      {actions?.held?.map((work) => (
        <HeldWorkCard key={work.request_id} seq={item.seq} work={work} agents={ctx.agents}
          response={chat.responses.get(responseKey(item.seq, work.request_id))} onOpenChannel={onOpenChannel} />
      ))}
      {actions?.schedules?.length ? <ScheduleNotes changes={actions.schedules} /> : null}
      {tasks.length ? (
        <div className="chat-tasks" role="group" aria-label="Handed over">
          {tasks.map((task) => <TaskChip key={task.task_id} task={task} agents={ctx.agents} onOpen={onOpenChannel} />)}
        </div>
      ) : null}
      {actions?.failed ? (
        <div className="chat-failed" role="alert">
          <span className="fv-chip fv-chip--failed"><TriangleAlert /> Nothing was started</span>
          <p className="fv-meta">{actions.failed}</p>
        </div>
      ) : null}
      {actions?.question ? (
        <QuestionCard channelId={ctx.channelId} seq={item.seq} question={actions.question} answer={chat.answers.get(item.seq)} />
      ) : null}
      {actions?.proposals?.map((proposal) => (
        <ProposalCard key={proposal.proposal_id} seq={item.seq} proposal={proposal} agents={ctx.agents}
          response={chat.responses.get(responseKey(item.seq, proposal.proposal_id))} onOpenChannel={onOpenChannel} />
      ))}
      {item.receipt ? (
        <div className="chat-receipt">
          {item.queued ? <button className="fv-btn fv-btn--ghost fv-btn--sm" onClick={cancel} disabled={cancelling}>Cancel</button> : null}
          {item.receipt.state === "seen"
            ? <span><CheckCheck aria-hidden /> Seen {clockTime(item.receipt.ts)}</span>
            : <span><Check aria-hidden /> Delivered</span>}
        </div>
      ) : null}
    </article>
  );
}
