import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import type { Agent } from "../../api/types";
import { reportError, useWorkspace } from "../../store/workspace";
import type { BlockContext } from "./blocks";
import type { ReplyDraft } from "./ReplyQuote";

const replyDrafts = new Map<string, ReplyDraft>();

/**
 * What a timeline and composer need for one conversation: loaded history,
 * members, the block context and the reply draft. The channel screen,
 * Everything, and Everything's side panel share it.
 */
export function useConversation(channelId: string, anchorSeq?: number, embedded = false) {
  const channel = useWorkspace((s) => s.channels[channelId]);
  const agentsById = useWorkspace((s) => s.agents);
  const runs = useWorkspace((s) => s.runs);
  const me = useWorkspace((s) => s.me);
  const alias = useWorkspace((s) => (s.everything?.channel_id ? s.everything.alias : null));
  const pane = useRef<HTMLElement>(null);
  const composerArea = useRef<HTMLDivElement>(null);

  const [reply, setReply] = useState<ReplyDraft | null>(() => replyDrafts.get(channelId) ?? null);
  const [replyLoading, setReplyLoading] = useState(false);
  const replyRequest = useRef(0);
  useEffect(() => {
    if (reply) replyDrafts.set(channelId, reply);
    else replyDrafts.delete(channelId);
  }, [channelId, reply]);
  useEffect(() => () => { replyRequest.current++; }, []);
  const clearReply = useCallback(() => {
    replyRequest.current++;
    setReply(null);
    setReplyLoading(false);
  }, []);
  const onReply = useCallback(async (seq: number, selection?: string) => {
    const request = ++replyRequest.current;
    setReplyLoading(true);
    try {
      const body = { reply_to_seq: seq, ...(selection !== undefined ? { reply_selection: selection } : {}) };
      const quote = await api.previewReply(channelId, body);
      if (request === replyRequest.current) setReply({ ...body, quote });
    } catch (error) {
      if (request === replyRequest.current) reportError(error);
    } finally {
      if (request === replyRequest.current) setReplyLoading(false);
    }
  }, [channelId]);

  // The composer floats over the timeline as frosted glass; the timeline reserves
  // its live height at the bottom so the newest message is never covered.
  useLayoutEffect(() => {
    const area = composerArea.current;
    const section = pane.current;
    if (!area || !section) return;
    // Toasts live outside the pane, so the root carries the height too and they stay clear of Send.
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      section.style.setProperty("--composer-h", `${area.offsetHeight}px`);
      root.style.setProperty("--toast-lift", `${area.offsetHeight}px`);
    });
    observer.observe(area);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--toast-lift");
    };
  }, [channelId]);

  useEffect(() => {
    if (anchorSeq === undefined) void useWorkspace.getState().loadTimeline(channelId);
    else void useWorkspace.getState().loadAround(channelId, anchorSeq);
  }, [channelId, anchorSeq]);

  const members = useMemo(
    () => (channel?.members ?? [])
      .filter((m) => m.member_kind === "agent")
      .map((m) => agentsById[m.member_id])
      .filter((agent): agent is Agent => !!agent),
    [channel?.members, agentsById],
  );

  const ctx = useMemo<BlockContext>(() => ({
    channelId,
    isDm: channel?.kind === "dm",
    archived: !!channel?.archived_at,
    embedded,
    cwd: channel?.cwd ?? "",
    agents: agentsById,
    memberIds: new Set(members.map((a) => a.agent_id)),
    handles: new Set([...Object.values(agentsById).map((a) => a.handle), ...(alias ? [alias] : [])]),
    displayName: me?.display_name ?? "You",
    runs,
    onReply,
  }), [channelId, channel?.kind, channel?.archived_at, channel?.cwd, embedded, agentsById, members, alias, me?.display_name, runs, onReply]);

  return { channel, members, ctx, pane, composerArea, reply, replyLoading, clearReply };
}

/** Changes whenever the skills a conversation offers may have changed. */
export function skillRevision(channel: { cwd: string; primary_agent_id: string | null }, members: Agent[]): string {
  return `${channel.cwd}:${channel.primary_agent_id}:${members.map((member) => `${member.agent_id}:${member.updated_at}`).join(",")}`;
}
