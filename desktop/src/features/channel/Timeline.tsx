import { ArrowDown } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { api } from "../../api/client";
import type { WorkspaceEvent } from "../../api/types";
import { buildTimeline, sortedEvents, type Block } from "../../lib/timeline";
import { useUi, type View } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { anchorTarget, revealAnchor } from "./anchors";
import {
  DelegatedMessage, Divider, HumanMessage, Notice, RoutingNotice, RunEnd, RunSegment, type BlockContext,
} from "./blocks";

interface TimelineProps {
  channelId: string;
  ctx: BlockContext;
  anchorSeq?: number;
  empty: ReactNode;
  /** Draw the loaded log another way (Everything's bubbles); scrolling, paging and read state stay the same. */
  render?: (events: WorkspaceEvent[]) => ReactNode;
}

const NEAR_BOTTOM = 80;
const EMPTY_QUEUE: never[] = [];

function isNearBottom(element: HTMLDivElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM;
}

export function Timeline({ channelId, ctx, anchorSeq, empty, render }: TimelineProps) {
  const timeline = useWorkspace((s) => s.timelines[channelId]);
  const runs = useWorkspace((s) => s.runs);
  const queue = useWorkspace((s) => s.queues[channelId] ?? EMPTY_QUEUE);
  const loadOlder = useWorkspace((s) => s.loadOlder);
  const view = useUi((s) => s.view);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastRead = useRef({ channelId, seq: 0 });
  // The newest seq when the reader scrolled away from the bottom; null while pinned.
  const [awayAt, setAwayAt] = useState<number | null>(null);
  // Until this time, scroll events come from our own smooth jump and don't count as scrolling away.
  const jumpingUntil = useRef(0);
  const jumpId = useId();

  const events = useMemo(() => (timeline ? sortedEvents(timeline.events) : []), [timeline]);
  const blocks = useMemo(() => buildTimeline(events, runs, queue), [events, runs, queue]);
  const latestSeq = events.length ? events[events.length - 1].seq : 0;
  const latestReplySeq = blocks.reduce((latest, block) => (
    block.type === "run" && !block.live ? Math.max(latest, block.messages.at(-1)?.seq ?? 0) : latest
  ), 0);
  const hasNewActivity = awayAt !== null && latestSeq > awayAt;

  // Keep the view pinned to the newest block while content grows (streaming).
  useLayoutEffect(() => {
    const element = scroller.current;
    const inner = content.current;
    if (!element || !inner) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current && anchorSeq === undefined) element.scrollTop = element.scrollHeight;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [anchorSeq]);

  // A different channel starts at its newest message.
  useEffect(() => {
    pinned.current = true;
    setAwayAt(null);
  }, [channelId]);

  // Jump to the exact rendered search hit, or open the thread that contains it.
  // Remember the navigation request (not just its seq) so picking the same hit
  // again reopens a closed thread, without reopening it on ordinary live updates.
  const anchored = useRef<{ view: View; seq: number; target: Element | string } | null>(null);
  useEffect(() => {
    if (anchorSeq === undefined) { anchored.current = null; return; }
    if (timeline?.loading) return;
    const event = timeline?.events[anchorSeq];
    if (!event) return;
    const target = anchorTarget(content.current, event);
    const alreadyAnchored = (next: Element | string) =>
      anchored.current?.view === view && anchored.current.seq === anchorSeq && anchored.current.target === next;
    if (target) {
      if (alreadyAnchored(target)) return;
      anchored.current = { view, seq: anchorSeq, target };
      pinned.current = false;
      revealAnchor(target);
    } else if ((event.kind === "message" || event.kind === "tool_call") && event.run_id
               && blocks.some((block) => block.type === "run" && block.thread?.runId === event.run_id)) {
      if (alreadyAnchored(event.run_id)) return;
      anchored.current = { view, seq: anchorSeq, target: event.run_id };
      pinned.current = false;
      useUi.getState().openThread(event.run_id);
    }
  }, [anchorSeq, timeline, blocks, view]);

  // Advance the read cursor after the newest message has been in view for 400ms.
  // Scroll and visibility changes can make the same seq readable (or unreadable)
  // without any new events. Use actual geometry, including during a smooth jump.
  useLayoutEffect(() => {
    if (lastRead.current.channelId !== channelId) lastRead.current = { channelId, seq: 0 };
    const element = scroller.current;
    if (!element || !latestSeq || latestSeq <= lastRead.current.seq) return;
    let timer: number | undefined;
    const canRead = () => !document.hidden && isNearBottom(element);
    const cancel = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const schedule = () => {
      if (!canRead()) {
        cancel();
        return;
      }
      if (timer !== undefined || latestSeq <= lastRead.current.seq) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (!canRead()) return;
        lastRead.current.seq = latestSeq;
        void api.markRead(channelId, latestSeq).catch(() => undefined);
      }, 400);
    };
    element.addEventListener("scroll", schedule);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      cancel();
      element.removeEventListener("scroll", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [channelId, latestSeq]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    const atBottom = isNearBottom(element);
    if (!atBottom && Date.now() < jumpingUntil.current) return;
    pinned.current = atBottom;
    if (atBottom !== (awayAt === null)) setAwayAt(atBottom ? null : latestSeq);
    if (element.scrollTop < 200 && timeline?.hasOlder && !timeline.loading) void loadOlder(channelId);
  };

  const jumpToLatest = (event: MouseEvent<HTMLButtonElement>) => {
    const element = scroller.current;
    if (!element) return;
    // The button disappears after activation. Keep keyboard scrolling in the conversation.
    if (document.activeElement === event.currentTarget) element.focus({ preventScroll: true });
    pinned.current = true;
    setAwayAt(null);
    jumpingUntil.current = Date.now() + 800;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  };

  if (timeline && !timeline.loading && events.length === 0) {
    return <div className="timeline timeline--empty">{empty}</div>;
  }

  return (
    <div className="timeline" ref={scroller} onScroll={onScroll} tabIndex={-1}
      role="log" aria-live="polite" aria-busy={timeline?.loading}>
      <div className="timeline-inner" ref={content}>
        {events.length === 0 ? (
          <TimelineSkeleton rows={4} />
        ) : timeline?.hasOlder && timeline.oldestSeq !== null && timeline.oldestSeq > 1 ? (
          timeline.loading
            ? <TimelineSkeleton rows={2} />
            : <div className="timeline-older fv-meta">Scroll up for earlier messages</div>
        ) : null}
        {render ? render(events) : blocks.map((block) => <BlockView key={block.key} block={block} ctx={ctx} latestReplySeq={latestReplySeq} />)}
      </div>
      {awayAt !== null ? (
        <div className="timeline-jump">
          <button type="button" className="fv-btn timeline-jump-btn"
            aria-labelledby={jumpId} aria-describedby={hasNewActivity ? `${jumpId}-activity` : undefined}
            onClick={jumpToLatest}>
            <ArrowDown aria-hidden="true" />
            <span id={jumpId}>Jump to latest</span>
            {hasNewActivity ? <span id={`${jumpId}-activity`} className="timeline-jump-activity">New activity</span> : null}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Message-shaped placeholders while a page of history loads: agents on the left, the person on the right. */
const SKELETON_ROWS = [
  { human: false, lines: ["92%", "64%"] },
  { human: true, lines: ["46%"] },
  { human: false, lines: ["78%", "88%", "40%"] },
  { human: true, lines: ["58%", "30%"] },
];

function TimelineSkeleton({ rows }: { rows: number }) {
  return (
    <div className="timeline-skeleton" role="status" aria-label="Loading earlier messages">
      {SKELETON_ROWS.slice(0, rows).map((row, index) => (
        <div key={index} className={row.human ? "skeleton-msg skeleton-msg--human" : "skeleton-msg"} aria-hidden="true">
          <span className="skeleton-avatar" />
          <span className="skeleton-name" />
          <div className="skeleton-lines">
            {row.lines.map((width, line) => <span key={line} className="skeleton-line" style={{ width }} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

function BlockView({ block, ctx, latestReplySeq }: { block: Block; ctx: BlockContext; latestReplySeq: number }) {
  switch (block.type) {
    case "human":
      return block.deleted ? null : <HumanMessage block={block} ctx={ctx} />;
    case "delegated":
      return <DelegatedMessage block={block} ctx={ctx} />;
    case "run":
      return <RunSegment block={block} ctx={ctx} latestReplySeq={latestReplySeq} />;
    case "routing":
      return <RoutingNotice event={block.event} ctx={ctx} />;
    case "run_end":
      return <RunEnd event={block.event} ctx={ctx} />;
    case "divider":
      return <Divider event={block.event} variant={block.variant} />;
    case "notice":
      return <Notice event={block.event} ctx={ctx} />;
  }
}
