import { ArrowLeft, ArrowUpRight, Hash, MessageSquare, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useUi } from "../../store/ui";
import { Composer } from "../channel/Composer";
import { ThreadPanel } from "../channel/ThreadPanel";
import { Timeline } from "../channel/Timeline";
import { skillRevision, useConversation } from "../channel/useConversation";

/** Another conversation open beside Everything, with its live timeline and composer. */
export function ChannelPanel({ channelId, anchorSeq }: { channelId: string; anchorSeq?: number }) {
  const { channel, members, ctx, pane, composerArea, reply, replyLoading, clearReply } = useConversation(channelId, anchorSeq, true);
  const threadRunId = useUi((s) => (s.detailTab === "thread" ? s.threadRunId : null));
  const closeThread = useUi((s) => s.closeThread);
  const closeSideChannel = useUi((s) => s.closeSideChannel);
  const setDetailOpen = useUi((s) => s.setDetailOpen);
  const openChannel = useUi((s) => s.openChannel);
  const heading = useRef<HTMLHeadingElement>(null);
  // Move reading and keyboard focus to the conversation that was just opened.
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  if (!channel) {
    return (
      <aside className="detail side-channel" aria-label="Conversation">
        <div className="detail-head">
          <h2 className="detail-title">Conversation unavailable</h2>
          <button className="fv-icon-btn" aria-label="Close conversation" onClick={() => setDetailOpen(false)}><X /></button>
        </div>
      </aside>
    );
  }
  const isDm = channel.kind === "dm";
  const title = isDm ? channel.name : `#${channel.name}`;
  if (threadRunId) {
    return <ThreadPanel key={threadRunId} runId={threadRunId} ctx={ctx}
      composer={channel.archived_at ? undefined : { destination: title, onFocus: closeThread }} />;
  }
  return (
    <aside className="detail side-channel" aria-label={title}>
      <div className="detail-head">
        <div className="thread-head">
          <button className="fv-icon-btn" aria-label="Back to connected channels" title="Back to connected channels" onClick={closeSideChannel}>
            <ArrowLeft />
          </button>
          {isDm ? <MessageSquare className="thread-head-icon" /> : <Hash className="thread-head-icon" />}
          <h2 className="detail-title side-channel-title" ref={heading} tabIndex={-1}>{channel.name}</h2>
        </div>
        <div className="side-channel-actions">
          <button className="fv-icon-btn" aria-label={`Go to ${title}`} title={`Go to ${title}`} onClick={() => openChannel(channelId)}><ArrowUpRight /></button>
          <button className="fv-icon-btn" aria-label="Close conversation" title="Close" onClick={() => setDetailOpen(false)}><X /></button>
        </div>
      </div>
      <section ref={pane} className="fv-pane-glass conversation" aria-label={title}>
        <Timeline channelId={channelId} ctx={ctx} anchorSeq={anchorSeq} empty={<p className="fv-meta">No messages yet</p>} />
        <div ref={composerArea} className="conversation-composer">
          {channel.archived_at ? <p className="fv-meta">Archived conversation · read only</p>
            : !isDm && channel.routing_mode === "unassigned" ? (
              <button className="fv-btn" onClick={() => openChannel(channelId)}>Choose a primary agent to write here</button>
            ) : (
              <Composer channelId={channelId} members={members} allowMentions={!isDm} skillRevision={skillRevision(channel, members)}
                reply={reply} replyLoading={replyLoading} displayName={ctx.displayName} onClearReply={clearReply} label={`Message ${title}`} />
            )}
        </div>
      </section>
    </aside>
  );
}
