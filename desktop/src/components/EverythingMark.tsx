import { Waypoints } from "lucide-react";

/** Everything's own avatar: an inverted tile, so it never reads as one of the agents. */
export function EverythingMark({ size = "md" }: { size?: "md" | "lg" }) {
  return <span className={`everything-mark${size === "lg" ? " everything-mark--lg" : ""}`} aria-hidden="true"><Waypoints /></span>;
}
