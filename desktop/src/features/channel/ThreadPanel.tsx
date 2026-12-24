import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { ArrowLeft, MessagesSquare, Pencil, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
import { AgentAvatar } from "../../components/Avatar";
import { Markdown } from "../../components/Markdown";
import { StatusBadge } from "../../components/Status";
import { hueStyle } from "../../lib/agents";
import { clockTime, duration } from "../../lib/format";
import { buildThread, runIsActive, sortedEvents, threadCounts, threadPrompt } from "../../lib/timeline";
import { useUi, type View } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { anchorTarget, revealAnchor } from "./anchors";
import { MessageContent, ToolRow, type BlockContext } from "./blocks";

const NEAR_BOTTOM = 60;

/**
 * One run's thread, Slack-style, in the detail column: the progress messages and
 * tool calls the channel folds away, in log order, with the live stream at the end.
 * The run's trigger supplies context when it is loaded. The final reply stays in the channel.
 */
export function ThreadPanel({ runId, ctx, anchorSeq, composer }: {
  runId: string;
  ctx: BlockContext;
  anchorSeq?: number;
  composer?: { destination: string; onFocus: () => void };
}) {
  const timeline = useWorkspace((s) => s.timelines[ctx.channelId]);
  const partial = useWorkspace((s) => s.partials[runId]?.text);
  const closeThread = useUi((s) => s.closeThread);
  const returnTab = useUi((s) => s.threadReturn);
  const setDetailOpen = useUi((s) => s.setDetailOpen);
  const view = useUi((s) => s.view);
  const run = ctx.runs[runId];
  const live = runIsActive(run?.status);

  const events = useMemo(() => (timeline ? sortedEvents(timeline.events) : []), [timeline]);
  const thread = useMemo(() => buildThread(events, runId), [events, runId]);
  const source = useQuery({
    queryKey: ["run", runId, run?.status], queryFn: () => api.run(runId), retry: false,
  });
  const prompt = useMemo(() => threadPrompt(events, source.data?.trigger_seq), [events, source.data?.trigger_seq]);
  const agentId = thread.agentId ?? run?.agent_id;
  const agent = agentId ? ctx.agents[agentId] : undefined;
  const updates = thread.items.filter((item) => item.type === "message").length;
  const tools = thread.items.reduce((total, item) => total + (item.type === "tools" ? item.tools.length : 0), 0);

  // Follow the stream while the reader is at the bottom; leave them be once they scroll up.
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(anchorSeq === undefined);
  const anchored = useRef<{ view: View; target: Element } | null>(null);
  useLayoutEffect(() => {
    const element = scroller.current;
    const inner = content.current;
    if (!element || !inner) return;
    if (pinned.current) element.scrollTop = element.scrollHeight;
    const observer = new ResizeObserver(() => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const event = anchorSeq === undefined ? undefined : timeline?.events[anchorSeq];
    if (!event || event.run_id !== runId || timeline?.loading) return;
    const target = anchorTarget(content.current, event);
    if (!target || (anchored.current?.view === view && anchored.current.target === target)) return;
    anchored.current = { view, target };
    pinned.current = false;
    revealAnchor(target);
  }, [anchorSeq, timeline, thread, runId, view]);
  const onScroll = () => {
    const element = scroller.current;
    if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM;
  };

  return (
    <aside className="detail thread-panel" id="run-thread" aria-label={`Thread${agent ? ` from ${agent.handle}` : ""}`}>
      <div className="detail-head">
        <div className="thread-head">
          {returnTab && (ctx.embedded || (!ctx.isDm && !ctx.archived)) ? (
            <button className="fv-icon-btn" aria-label={ctx.embedded ? "Back to conversation" : "Back to channel details"}
              title={ctx.embedded ? "Back to conversation" : "Back to channel details"} onClick={closeThread}>
              <ArrowLeft />
            </button>
          ) : <MessagesSquare className="thread-head-icon" />}
          <h2 className="detail-title">Thread</h2>
          {agent ? <span className="fv-name" style={hueStyle(agent)}>{agent.handle}</span> : null}
        </div>
        <button className="fv-icon-btn" aria-label="Close thread" onClick={() => setDetailOpen(false)}><X /></button>
      </div>
      {prompt ? (
        <div className="thread-origin">
          <span className="fv-label">Original message</span>
          <p title={prompt}>{prompt}</p>
        </div>
      ) : null}
      <div className="thread-meta">
        {live ? (
          <StatusBadge state={run?.status === "queued" ? "queued" : "working"}
            since={run?.status === "queued" ? undefined : run?.started_at ?? undefined} />
        ) : (
          <span className="fv-meta">
            {run?.status === "failed" ? "Failed" : run?.status === "cancelled" ? "Cancelled" : "Finished"}
            {run?.duration_ms !== null && run?.duration_ms !== undefined ? ` after ${duration(run.duration_ms)}` : ""}
          </span>
        )}
        <span className="fv-meta">{threadCounts(updates, tools)}</span>
      </div>
      <div className="detail-body thread-body" ref={scroller} onScroll={onScroll} role="log" tabIndex={0} aria-label="Thread updates" aria-live="polite">
        <div className="thread-items" ref={content}>
          {thread.items.length === 0 && !partial ? (
            <p className="detail-empty fv-meta">{live ? "Waiting for the first update…" : "This run left nothing in its thread."}</p>
          ) : null}
          {thread.items.map((item) => item.type === "message" ? (
            <div key={item.key} className="thread-msg">
              <div className="thread-msg-head">
                <AgentAvatar agent={agent} className="thread-avatar" />
                <span className="fv-meta">{clockTime(item.event.ts)}</span>
              </div>
              <div className="fv-msg-body">
                <MessageContent message={item.event} text={item.event.payload.text} ctx={ctx} inThread />
              </div>
            </div>
          ) : (
            <div key={item.key} className="fv-tools thread-tools">
              {item.tools.map((entry) => <ToolRow key={entry.call.seq} entry={entry} cwd={ctx.cwd} />)}
            </div>
          ))}
          {live && partial ? (
            <div className="thread-msg">
              <div className="thread-msg-head">
                <AgentAvatar agent={agent} className="thread-avatar" />
                <span className="fv-meta">writing…</span>
              </div>
              <div className="fv-msg-body">
                <div className="partial-text">
                  <Markdown text={partial} handles={ctx.handles} agents={ctx.agents} caret />
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {composer ? (
        <footer className="thread-footer">
          <button type="button" className="fv-btn thread-compose" onClick={composer.onFocus}
            title={`Compose in ${composer.destination}`}>
            <Pencil /> <span>Compose in <strong>{composer.destination}</strong></span>
          </button>
        </footer>
      ) : null}
    </aside>
  );
}
