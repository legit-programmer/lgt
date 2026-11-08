import { ChevronDown, ChevronUp } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Collapsed height, and how much taller content must be before it collapses (so a line or two never hides). */
const COLLAPSED_PX = 300;
const SLACK_PX = 96;

/**
 * Caps long content at a fixed height with a fade at the bottom and a
 * "Show more" toggle. Expanding animates to the content's measured height once
 * (no continuous repaint), and later growth such as an edit is tracked.
 */
export function Collapsible({ children }: { children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => setHeight(element.scrollHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const long = height > COLLAPSED_PX + SLACK_PX;
  return (
    <>
      <div className={`fv-collapsible${long && !expanded ? " is-collapsed" : ""}`}
        style={long ? { maxHeight: expanded ? height : COLLAPSED_PX } : undefined}>
        <div ref={content}>{children}</div>
      </div>
      {long ? (
        <button type="button" className="fv-collapsible-toggle" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? <><ChevronUp /> Show less</> : <><ChevronDown /> Show more</>}
        </button>
      ) : null}
    </>
  );
}
