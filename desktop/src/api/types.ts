// Types for the Lgt backend API (docs/backend-reference.md).

export type HarnessId = "codex" | "claude" | "gemini" | "custom" | (string & {});

export interface Avatar {
  style: string;
  seed: string;
}

export interface Agent {
  agent_id: string;
  handle: string;
  name: string;
  description: string;
  harness: HarnessId;
  model: string;
  reasoning_effort?: string | null;
  system_prompt: string;
  allowed_tools: string[];
  default_cwd: string | null;
  permission_mode: string;
  created_at: string;
  updated_at: string;
  avatar: Avatar;
  hue: number;
  extra_args: string[];
  command: string[];
  retired_at: string | null;
  dm_channel_id: string | null;
}

export interface AgentInput {
  handle: string;
  name: string;
  description: string;
  harness: HarnessId;
  model: string;
  reasoning_effort?: string | null;
  system_prompt: string;
  allowed_tools: string[];
  default_cwd: string | null;
  avatar: Avatar | null;
  extra_args: string[];
  command: string[];
}

export interface HarnessCapabilities {
  resume: boolean;
  interrupt: boolean;
  text_delta: boolean;
  allowed_tools: boolean;
  image_input: boolean;
  usage: boolean;
  rate_limits: boolean;
  /** Takes queued messages into a running turn. */
  steer: boolean;
}

export interface HarnessModel {
  id: string;
  label: string;
  description: string;
  default: boolean;
  reasoning_modes: { id: string; label: string; description: string }[];
  default_reasoning_effort: string | null;
}

export interface HarnessTool {
  id: string;
  label: string;
  description: string;
}

export interface Harness {
  error?: string | null;
  harness: HarnessId;
  found: boolean;
  path: string | null;
  version: string | null;
  auth: "signed_in" | "signed_out" | "unknown";
  capabilities: HarnessCapabilities;
  models: HarnessModel[];
  tools: HarnessTool[];
}

export interface Template {
  id: string;
  name: string;
  description: string;
  harness: HarnessId;
  model: string;
  system_prompt: string;
  allowed_tools: string[];
}

export interface SkillExecutor {
  agent_id: string;
  handle: string;
  in_channel: boolean;
  eligible: boolean;
  reason: string | null;
  reason_code: "harness_mismatch" | "tools" | "unavailable" | null;
}

export interface SkillInstallation {
  skill_id: string;
  name: string;
  description: string;
  harness: HarnessId;
  path: string;
  scope: string;
  plugin_id: string | null;
  enabled: boolean;
  required_tools: string[] | null;
  unavailable_reason: string | null;
}

export interface SkillEntry extends SkillInstallation {
  agents: SkillExecutor[];
  eligible_agent_ids: string[];
  default_agent_id: string | null;
  recommended_agent_id: string | null;
  status: "ready" | "choose_agent" | "unavailable";
  reason: string | null;
}

export interface SkillCatalog {
  channel_id: string;
  kind: "channel" | "dm";
  skills: SkillEntry[];
  errors: { harness: string; message: string }[];
}

export interface SkillInvocation extends SkillInstallation {
  arguments: string;
  agent_id: string;
}

export interface Member {
  member_kind: "human" | "agent";
  member_id: string;
  joined_at: string;
}

export interface Preview {
  seq: number;
  kind: string;
  author_id: string;
  text_excerpt: string;
}

export interface ActiveRunRef {
  run_id: string;
  agent_id: string;
  status: RunStatus;
  started_at: string | null;
}

export interface Channel {
  channel_id: string;
  kind: "channel" | "dm";
  name: string;
  cwd: string;
  cwd_managed: boolean;
  next_seq: number;
  created_at: string;
  archived_at: string | null;
  primary_agent_id: string | null;
  ownership_version: number;
  allow_handoff: boolean;
  focus_mode: boolean;
  checkpoint_mode: "deferred" | "cli";
  /** The one conversation that works across channels; see EverythingState. Absent on servers without it. */
  everything?: boolean;
}

export interface ChannelSummary extends Channel {
  routing_mode: "primary" | "unassigned" | "dm";
  active_task_agent_ids: string[];
  members: Member[];
  last_activity_at: string;
  preview: Preview | null;
  unread_count: number;
  active_runs: ActiveRunRef[];
}

export type RunStatus = "queued" | "starting" | "running" | "completed" | "failed" | "cancelled";

export interface RunError {
  code: string;
  message: string;
  exit_code: number | null;
  signal: string | null;
}

export interface TokenCounters {
  tokens_in: number;
  tokens_out: number;
  tokens_cached_in: number;
  tokens_cache_creation: number;
  tokens_reasoning: number;
  tokens_total: number;
}

export interface Run extends TokenCounters {
  task_owner_id: string | null;
  ownership_version: number;
  run_id: string;
  channel_id: string;
  agent_id: string;
  trigger_seq: number;
  session_mode: "resume" | "cold";
  harness: HarnessId;
  cwd: string;
  status: RunStatus;
  error: RunError | null;
  exit_code: number | null;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
}

export interface RunLog {
  run_id: string;
  lines: string[];
  truncated: boolean;
}

export interface Activity {
  kind: "tool" | "writing" | "working";
  summary: string;
  since: string;
}

export interface AgentStatus {
  agent_id: string;
  /** `done` and `needs_you` (the reply ends with a question) last until the person reads the reply. */
  state: "idle" | "working" | "queued" | "failed" | "done" | "needs_you";
  active_runs: { run_id: string; channel_id: string; started_at: string | null }[];
  activity: Activity | null;
  /** The unread question its latest reply ended with, also while it is busy with other work. Absent on servers without it. */
  question?: { run_id: string; channel_id: string; seq: number; text: string } | null;
  last_failure: { run_id: string; error: RunError | null; at: string | null } | null;
}

export interface ContextStats {
  channel_id: string;
  agent_id: string;
  mode: "resume" | "cold";
  start_seq: number;
  messages_in_context: number;
  context_tokens: number | null;
  model_context_window: number | null;
  checkpoint_seq: number | null;
}

export interface UsageRow extends TokenCounters {
  agent?: string;
  channel?: string;
  day?: string;
  run_count: number;
}

export interface LimitWindow {
  used_percent?: number;
  usedPercent?: number;
  window_duration_mins?: number | null;
  windowDurationMins?: number | null;
  resets_at?: number | string | null;
  resetsAt?: number | string | null;
}

export interface HarnessLimits {
  primary?: LimitWindow | null;
  secondary?: LimitWindow | null;
  plan_type?: string | null;
  planType?: string | null;
  [key: string]: unknown;
}

export interface Profile {
  human_id: string;
  display_name: string;
}

/** The CLIs that can write checkpoint summaries. */
export type SummarizerHarness = "claude" | "codex";

/** GET /workspace/settings and the workspace_settings frame. */
export interface WorkspaceSettings {
  checkpoint_summarizer: {
    /** Tried first; the other CLI is the fallback, with its configured model. */
    harness: SummarizerHarness;
    /** null uses the harness's configured model (default_models). */
    model: string | null;
    /** Configured models; a null Codex model leaves the choice to the Codex CLI. */
    default_models: Record<SummarizerHarness, string | null>;
  };
  checkpoints: {
    default_mode: "deferred" | "cli";
    threshold_chars: number;
    tail_chars: number;
    summary_chars: number;
  };
}

/** GET /connections and the connections frame: services the person connects once for every agent. */
export interface ConnectionService {
  id: string;
  name: string;
  description: string;
  /** waiting: a sign-in page is open. expired: the service ended the connection. */
  status: "disconnected" | "waiting" | "connected" | "expired";
  access: "read" | "full";
}

export interface ConnectionsState {
  configured: boolean;
  /** Where the Composio key is kept; null without one. The key itself never leaves the backend. */
  key_storage: "keychain" | "file" | null;
  error: string | null;
  services: ConnectionService[];
}

/** Server-owned review inbox, independent of unread counts and loaded timelines. */
export interface FinishedWorkItem {
  run_id: string;
  channel_id: string;
  channel_name: string;
  channel_kind: "channel" | "dm";
  agent_id: string;
  agent_handle: string;
  status: "completed" | "failed" | "cancelled";
  ended_at: string;
  anchor_seq: number;
  has_reply: boolean;
}

export interface FinishedWork {
  enabled: boolean;
  items: FinishedWorkItem[];
}

export interface Command {
  name: string;
  description: string;
  usage: string;
}

export interface QueueItem {
  queue_id: number;
  event_seq: number;
  agent_id: string | null;
  state: "awaiting_route" | "awaiting_agent";
  created_at: string;
  /** The recipient's running turn can take this message now. */
  steerable: boolean;
}

export interface AttachmentSummary {
  attachment_id: string;
  filename: string;
  media_type: string;
  size_bytes: number;
}

export interface Attachment extends AttachmentSummary {
  channel_id: string;
  sha256: string;
  message_seq: number | null;
  created_at: string;
  url: string;
}

export interface ArtefactSource {
  path: string;
  revision: string;
}

export type ArtefactAttachment = Attachment & { source: ArtefactSource };

export interface SearchResults {
  channels: { channel_id: string; name: string }[];
  agents: { agent_id: string; handle: string; name: string }[];
  messages: { channel_id: string; seq: number; kind: string; author_id: string; text: string }[];
}

// Events ---------------------------------------------------------------

/** "everything": work handed to a channel from the Everything conversation. */
export type AuthorKind = "human" | "agent" | "system" | "everything";

export interface WorkspaceEvent<P = Record<string, unknown>> {
  id: number;
  channel_id: string;
  seq: number;
  ts: string;
  kind: string;
  author_kind: AuthorKind;
  author_id: string;
  run_id: string | null;
  chain_id: number;
  hop: number;
  payload: P;
}

export interface ReplyQuote {
  seq: number;
  author_id: string;
  author_kind: AuthorKind;
  author_handle: string;
  text: string;
  truncated: boolean;
  selected: boolean;
}

export interface ReplyRequest {
  reply_to_seq: number;
  reply_selection?: string;
}

export interface SendMessageRequest extends Partial<ReplyRequest> {
  text: string;
  mentions?: string[];
  send_once_to?: string;
  attachments?: string[];
  /** Everything only: the question this message answers. */
  answers_seq?: number;
}

export interface MessagePayload {
  /** Everything only: what a reply set in motion. */
  everything?: EverythingActions;
  /** On a message handed to a channel: the task it starts or continues. */
  everything_task?: { task_id: string; title: string; /** Set when Everything chose it for this thread. */ focus_mode?: boolean };
  answers_seq?: number;
  artefact?: Artefact & { cwd: string };
  text: string;
  mentions: string[];
  send_once_to?: string;
  author_handle?: string;
  transfer?: MessageTransfer;
  transfers?: MessageTransfer[];
  attachments?: AttachmentSummary[];
  reply?: ReplyQuote;
  skill?: SkillInvocation;
}

export interface MessageTransfer {
  mode: "handoff" | "delegation";
  target: string;
  text: string;
  source: string;
  ownership_version: number;
}

export interface ToolSummaryPayload {
  tools: Record<string, number>;
  total: number;
  author_handle: string;
}

export interface ToolCallPayload {
  tool_call_id: string;
  tool?: string;
  label?: string;
  summary?: string;
  name?: string;
  input?: unknown;
  author_handle?: string;
}

export interface ToolResultPayload {
  tool_call_id: string;
  is_error: boolean;
  exit_code?: number | null;
  duration_ms?: number | null;
  bytes?: number;
  lines?: number;
  truncated?: boolean;
  output?: string;
  /** Images the tool returned, stored as attachments of this event. `output` keeps an `[image: …]` line for each. */
  images?: AttachmentSummary[];
  /** Images left out for exceeding the attachment size limit or the channel quota. */
  images_omitted?: number;
}

export interface RunStatusPayload {
  skill?: SkillInvocation;
  run_id: string;
  agent_id: string;
  status: RunStatus;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
  error?: RunError;
  text?: string;
  /** The `queued` status only: seqs of the messages this run picked up. */
  delivery_seqs?: number[];
  /**
   * Terminal statuses only: seq of the run's final reply, or null when it has none.
   * Absent on runs logged before threads; those keep every message in the channel.
   */
  final_seq?: number | null;
}

export interface RoutingPayload {
  for_seqs: number[];
  agents: string[];
  /** Present only on historical router events. */
  suggested_agents?: string[];
  method: "mention" | "router" | "primary" | "skill" | "send_once" | "everything";
  reason_code: "mention" | "router" | "primary" | "skill" | "send_once" | "everything" | "router_failed_random" | "none" | "unassigned";
  reason: string;
  error?: string;
}

// Everything --------------------------------------------------------------

export interface EverythingChannel {
  channel_id: string;
  purpose: string | null;
  summary: string | null;
  summary_status: "pending" | "running" | "ready" | "failed";
  summary_error: string | null;
  summary_updated_at: string | null;
}

export type EverythingTaskStatus = "pending" | "running" | "finished" | "failed" | "cancelled";

/** An open task, with the agents busy on it now. */
export interface EverythingLiveTask {
  task_id: string;
  channel_id: string;
  status: EverythingTaskStatus;
  agents: { agent_id: string; run_id: string; status: RunStatus; activity: string | null }[];
}

/** What Everything is doing on its current reply. */
export interface EverythingActivity {
  phase: "thinking" | "reading" | "looking" | "retrying" | "writing" | "delegating" | "summarizing" | "asking" | "proposing" | "scheduling";
  /** The conversation whose update it is reading, or the connected app it is looking in. */
  channel_name: string | null;
}

/** The CLI and model for Everything alone, in place of its agent's own. */
export interface EverythingRuntime {
  harness: string;
  model: string;
  reasoning_effort: string | null;
}

export interface EverythingState {
  /** Null until the person sets Everything up. */
  channel_id: string | null;
  alias: string;
  agent_id: string | null;
  /** Null while it isn't replying, or its agent is still starting. */
  activity: EverythingActivity | null;
  /** Null uses the agent's own CLI and model. Absent on servers without it. */
  runtime?: EverythingRuntime | null;
  /** How it looks after its work unasked; `running` during such a look, which may end without a message. Absent on servers without it. */
  check_ups?: { enabled: boolean; every_minutes: number; last_at: string | null; running: boolean };
  channels: EverythingChannel[];
  tasks: EverythingLiveTask[];
  /** Work it repeats at the person's request. Absent on servers without it. */
  schedules?: EverythingSchedule[];
}

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** Weekdays and a 24-hour time, by the clock of the computer that runs Lgt. */
export interface EverythingTiming {
  days: Weekday[];
  time: string;
}

export interface EverythingSchedule extends EverythingTiming {
  schedule_id: string;
  title: string;
  prompt: string;
  paused: boolean;
  last_at: string | null;
  /** Null while it is paused. In the past when it is due and about to start. */
  next_at: string | null;
}

export interface EverythingNewAgent {
  handle: string;
  name: string;
  description: string;
  harness: string;
  model: string;
  system_prompt: string;
}

export interface EverythingProposal {
  proposal_id: string;
  kind: "channel" | "agent";
  name: string;
  reason: string;
  agent_ids: string[];
  new_agents: EverythingNewAgent[];
  purpose?: string | null;
  primary?: string | null;
  cwd?: string | null;
  first_task?: { title: string; prompt: string } | null;
  /** The channel a proposed agent would join. */
  channel_id?: string | null;
  channel_name?: string | null;
}

export interface EverythingActions {
  tasks?: { task_id: string; channel_id: string; channel_name: string; title: string }[];
  proposals?: EverythingProposal[];
  question?: { question: string; options: string[] };
  /** What it looked up in connected apps for this message. */
  apps?: EverythingLook[];
  /** Changes in connected apps that wait for the person. */
  changes?: EverythingChange[];
  /** Work that follows from what an app returned, so it waits for the person too. */
  held?: EverythingHeldWork[];
  /** Changes to the repeating work, already saved. */
  schedules?: EverythingScheduleChange[];
  /** Why a requested action was rejected, once the agent could not correct it. */
  failed?: string;
}

export interface EverythingScheduleChange extends EverythingTiming {
  change: "added" | "changed" | "paused" | "resumed" | "removed";
  schedule_id: string;
  title: string;
}

export interface EverythingLook {
  /** The service's id, as in `ConnectionService`. */
  app: string;
  app_name: string;
  action: string;
  arguments: Record<string, unknown>;
}

export interface EverythingChange extends EverythingLook {
  request_id: string;
  tool: string;
  deletes: boolean;
}

export interface EverythingHeldWork {
  request_id: string;
  type: "delegate" | "follow_up";
  title: string;
  prompt: string;
  channel: string;
  channel_name: string;
  /** Absent when the work goes on with whoever has it. */
  agent?: string;
}

/** An `everything_task` event: a task's status after each change. */
export interface EverythingTaskPayload {
  task_id: string;
  source_seq: number;
  channel_id: string;
  channel_name: string;
  agent_id: string | null;
  title: string;
  status: EverythingTaskStatus;
  error: string | null;
  /** The message that started the task in its channel. */
  message_seq: number | null;
}

/**
 * An `everything_response` event: the person's decision on a proposal, a change or held work, by its id.
 * An approved change gets a second one with its outcome.
 */
export interface EverythingResponsePayload {
  target_seq: number;
  proposal_id: string;
  decision: "approved" | "declined" | "done" | "failed" | "unknown";
  text: string;
  /** Why a change failed, or why nobody knows whether it was made. */
  error?: string;
  channel_id?: string;
  agent_ids?: string[];
}

export interface EverythingApproval {
  name?: string;
  cwd?: string;
  agent_ids?: string[];
  new_agents?: EverythingNewAgent[];
  primary?: string;
}

// WebSocket frames --------------------------------------------------------

export interface Device {
  device_id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface DevicePairing {
  type: "lgt-device";
  version: 1;
  url: string;
  device_id: string;
  name: string;
  token: string;
}

export interface ConnectionInfo {
  device_id: string | null;
  local_admin: boolean;
}

export interface Artefact {
  name: string;
  path: string;
  kind: "markdown" | "html" | "pdf";
  size_bytes: number;
  revision: string;
  modified_at: string;
}

export interface SavedMessage {
  channel_id: string;
  seq: number;
  saved_at: string;
  channel_name: string;
  channel_kind: "channel" | "dm";
  archived_at: string | null;
  author_kind: "human" | "agent";
  author_id: string;
  author_name: string;
  text_excerpt: string;
}

export type ServerFrame =
  | { type: "artefact_open"; channel_id: string; artefact: Artefact & { cwd: string } }
  | { type: "event"; event: WorkspaceEvent }
  | { type: "delta"; run_id: string; channel_id: string; text: string }
  | { type: "partial_snapshot"; run_id: string; channel_id: string; text: string }
  | { type: "queue"; channel_id: string; items: QueueItem[] }
  | ({ type: "channel_summary" } & ChannelSummary)
  | ({ type: "agent_status" } & AgentStatus)
  | ({ type: "context" } & ContextStats)
  | ({ type: "usage"; group_by?: string; totals?: UsageRow[]; run_id?: string; agent_id?: string;
      channel_id?: string; harness?: string } & Partial<TokenCounters>)
  | { type: "harness_limits"; harness: string; limits: HarnessLimits | null }
  | ({ type: "me" } & Profile)
  | { type: "saved_messages"; items: SavedMessage[] }
  | ({ type: "workspace_settings" } & WorkspaceSettings)
  | ({ type: "finished_work" } & FinishedWork)
  | ({ type: "everything" } & EverythingState)
  | ({ type: "connections" } & ConnectionsState)
  | ({ type: "agent" } & Agent)
  | { type: "cursor"; last_id: number }
  | { type: "resync"; channels: string[]; last_id?: number }
  | { type: "error"; error: { code: string; message: string } };

export type ClientCommand =
  | ({ type: "send_message"; channel_id: string } & SendMessageRequest)
  | { type: "edit_message"; channel_id: string; target_seq: number; text?: string; deleted?: boolean }
  | { type: "cancel_run"; run_id: string }
  | { type: "new_context"; channel_id: string }
  | { type: "cancel_delivery"; channel_id: string; target_seq: number; agent_ids?: string[] };
