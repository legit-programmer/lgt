import type { Agent, AgentStatus, ChannelSummary } from "../api/types";
import { plainText } from "./format";
import { isMobile } from "./platform";

/** An unread question an agent ended its reply with, worded for the tray and notifications. */
export interface WaitingQuestion {
  /** The run that asked, so one question is announced once. */
  id: string;
  /** "scout needs you in #design" */
  label: string;
  text: string;
  target: { channelId: string; seq: number };
}

/** Notifications show about four lines; a question that is longer keeps its end, where it asks. */
const TEXT_LIMIT = 220;

function clipStart(text: string): string {
  return text.length <= TEXT_LIMIT ? text : `…${text.slice(-TEXT_LIMIT).trimStart()}`;
}

/** The questions the server reports as unread, one per agent at most. */
export function waitingQuestions(statuses: Record<string, AgentStatus>, agents: Record<string, Agent>,
  channels: Record<string, ChannelSummary>): WaitingQuestion[] {
  return Object.values(statuses).flatMap(({ agent_id, question }) => {
    const agent = agents[agent_id];
    if (!question || !agent || agent.retired_at) return [];
    const channel = channels[question.channel_id];
    const name = channel?.everything ? "Everything" : agent.handle;
    const place = channel?.kind === "channel" && !channel.everything ? ` in #${channel.name}` : "";
    return [{
      id: question.run_id,
      label: `${name} needs you${place}`,
      text: clipStart(plainText(question.text)),
      target: { channelId: question.channel_id, seq: question.seq },
    }];
  }).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Whether the person can be looking at this window. A desktop window that is
 * behind others or in the tray still counts as visible to the page, so there it
 * also needs the focus.
 */
export function isWatching(): boolean {
  return !document.hidden && (isMobile || document.hasFocus());
}
