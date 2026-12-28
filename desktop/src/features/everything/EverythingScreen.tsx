import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal, PanelRight, RotateCcw, Search, Settings2, Square } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { api } from "../../api/client";
import type { ChannelSummary, EverythingState } from "../../api/types";
import { EverythingMark } from "../../components/EverythingMark";
import { StatusBadge } from "../../components/Status";
import { TopBarSlot } from "../../components/TopBar";
import { useCompactLayout } from "../../lib/platform";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import { Composer } from "../channel/Composer";
import { Timeline } from "../channel/Timeline";
import { useConversation } from "../channel/useConversation";
import { ChannelPanel } from "./ChannelPanel";
import { ChatView } from "./ChatView";
import { EverythingPanel } from "./EverythingPanel";
import "./Everything.css";

interface EverythingScreenProps {
  channelId: string;
  anchorSeq?: number;
}

/** The conversation loads before the socket's first `everything` frame, so wait for both. */
export function EverythingScreen(props: EverythingScreenProps) {
  const state = useWorkspace((s) => s.everything);
  return state ? <Conversation {...props} state={state} /> : null;
}

function Conversation({ channelId, anchorSeq, state }: EverythingScreenProps & { state: EverythingState }) {
  const { channel, ctx, pane, composerArea, reply, replyLoading, clearReply } = useConversation(channelId, anchorSeq);
  const detailOpen = useUi((s) => s.detailOpen);
  const sideChannel = useUi((s) => (s.detailOpen ? s.sideChannel : null));
  const compact = useCompactLayout();
  const opener = useRef<Element | null>(null);

  const openChannel = useCallback((id: string, seq?: number) => {
    opener.current = document.activeElement;
    useUi.getState().openSideChannel(id, seq);
  }, []);
  // Closing the side conversation returns focus to what opened it.
  useEffect(() => {
    if (sideChannel || !opener.current) return;
    if (document.activeElement === document.body && opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
    opener.current = null;
  }, [sideChannel]);

  if (!channel) return null;
  return (
    <div className={`channel-screen everything-screen${sideChannel ? " has-side-channel" : ""}`}>
      <section ref={pane} inert={compact && detailOpen} className="fv-pane-glass conversation" aria-label="Everything">
        <EverythingHeader channel={channel} alias={state.alias} checking={state.check_ups?.running ?? false} />
        <Timeline channelId={channelId} ctx={ctx} anchorSeq={anchorSeq}
          empty={(
            <div className="everything-empty">
              <EverythingMark size="lg" />
              <h2>What do you need?</h2>
              <p className="fv-meta">Text it like a person. Work goes to the right channel, and you can keep chatting while it runs.</p>
            </div>
          )}
          render={(events) => (
            <ChatView events={events} ctx={ctx} activity={state.activity} hasChannels={state.channels.length > 0} alias={state.alias} agentId={state.runtime ? null : state.agent_id} onOpenChannel={openChannel} />
          )} />
        <div ref={composerArea} className="conversation-composer">
          <Composer channelId={channelId} members={[]} allowMentions={false} simple reply={reply} replyLoading={replyLoading}
            displayName={ctx.displayName} onClearReply={clearReply} label="Message Everything" />
        </div>
      </section>
      {!detailOpen ? null : sideChannel
        ? <ChannelPanel key={`${sideChannel.channelId}:${sideChannel.anchorSeq ?? ""}`} channelId={sideChannel.channelId} anchorSeq={sideChannel.anchorSeq} />
        : <EverythingPanel state={state} onOpenChannel={openChannel} />}
    </div>
  );
}

function EverythingHeader({ channel, alias, checking }: { channel: ChannelSummary; alias: string; checking: boolean }) {
  const navigate = useUi((s) => s.navigate);
  const detailOpen = useUi((s) => s.detailOpen);
  const setDetailOpen = useUi((s) => s.setDetailOpen);
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);
  const run = channel.active_runs[0];
  const attempt = (action: () => Promise<unknown>) => void action().catch(reportError);
  return (
    <>
      <TopBarSlot target="title">
        <EverythingMark />
        <h1 className="topbar-heading">Everything</h1>
        <span className="fv-meta">@{alias}</span>
        {run ? <span className="topbar-passive"><StatusBadge state="working" label={checking ? "Checking on work" : "Typing"} plain /></span> : null}
      </TopBarSlot>
      <TopBarSlot target="actions">
        <button className="fv-icon-btn" aria-label="Search" onClick={() => setPaletteOpen(true)}><Search /></button>
        <button className="fv-icon-btn" id="detail-toggle" aria-label="Connected channels" aria-pressed={detailOpen}
          onClick={() => setDetailOpen(!detailOpen)} title={`${detailOpen ? "Hide" : "Show"} panel (Ctrl+Alt+B)`} aria-keyshortcuts="Control+Alt+B">
          <PanelRight />
        </button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="fv-icon-btn" aria-label="Everything actions"><MoreHorizontal /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="fv-menu fv-glass" align="end" sideOffset={6}>
              {run ? (
                <DropdownMenu.Item className="fv-menu-item" onSelect={() => attempt(() => api.cancelRun(run.run_id))}><Square /> {checking ? "Stop this check-up" : "Stop this reply"}</DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Item className="fv-menu-item" onSelect={() => attempt(() => api.newContext(channel.channel_id))}><RotateCcw /> Fresh start</DropdownMenu.Item>
              <DropdownMenu.Item className="fv-menu-item" onSelect={() => navigate({ kind: "settings", section: "everything" })}><Settings2 /> Settings</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </TopBarSlot>
    </>
  );
}
