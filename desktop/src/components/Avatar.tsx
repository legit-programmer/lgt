import type { Agent, AgentStatus } from "../api/types";
import { hueStyle, initial } from "../lib/agents";
import { Ember } from "./Ember";

interface AgentAvatarProps {
  agent: Pick<Agent, "name" | "hue" | "avatar"> | null | undefined;
  /** Give the agent's state where the avatar stands for the agent now, beside a StatusBadge that names it. */
  state?: AgentStatus["state"] | null;
  size?: "md" | "lg" | "xl";
  className?: string;
}

/** An agent's face, drawn from the seed the backend stores. The stored style is always "ember" today. */
export function AgentAvatar({ agent, state, size = "md", className = "" }: AgentAvatarProps) {
  const seed = agent?.avatar?.seed;
  const classes = ["fv-avatar", seed && "fv-avatar--agent", size !== "md" && `fv-avatar--${size}`, className];
  return (
    <span className={classes.filter(Boolean).join(" ")} style={hueStyle(agent)} aria-hidden="true">
      {seed ? <Ember seed={seed} hue={agent?.hue} state={state} /> : initial(agent?.name ?? "?")}
    </span>
  );
}

export function PersonAvatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  return (
    <span className={`fv-avatar fv-avatar--person${size === "lg" ? " fv-avatar--lg" : ""}`} aria-hidden="true">
      {initial(name)}
    </span>
  );
}
