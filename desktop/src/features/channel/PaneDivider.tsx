import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clampShare, DEFAULT_ARTEFACTS_SHARE, useUi } from "../../store/ui";

const KEY_STEP = 0.02;

/**
 * The draggable line between the conversation and the artefact panel. It sets
 * the panel's share of the channel's width: drag it, use the arrow keys, or
 * double-click to return to half. The share is a stored window preference.
 */
export function PaneDivider({ container }: { container: React.RefObject<HTMLElement | null> }) {
  const share = useUi((s) => s.artefactsShare);
  const setShare = useUi((s) => s.setArtefactsShare);
  const [dragging, setDragging] = useState(false);
  const width = useRef(0);
  // Closing the panel mid-drag must not leave the page in resize mode.
  useEffect(() => () => document.documentElement.classList.remove("is-resizing-panes"), []);

  const shareAt = (clientX: number) => {
    const rect = container.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return share;
    width.current = rect.width;
    return clampShare((rect.right - clientX) / rect.width, rect.width);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // Capture keeps the drag even over the HTML artefact's iframe.
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    document.documentElement.classList.add("is-resizing-panes");
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging) setShare(shareAt(event.clientX), false);
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
    document.documentElement.classList.remove("is-resizing-panes");
    setShare(shareAt(event.clientX), true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowLeft" ? KEY_STEP : event.key === "ArrowRight" ? -KEY_STEP : 0;
    if (event.key === "Home" || event.key === "End" || step) {
      event.preventDefault();
      const total = container.current?.getBoundingClientRect().width ?? width.current;
      const next = event.key === "Home" ? 1 : event.key === "End" ? 0 : share + step;
      setShare(clampShare(next, total), true);
    }
  };

  return (
    <div className={`pane-divider${dragging ? " is-dragging" : ""}`}
      role="separator" aria-orientation="vertical" aria-label="Resize the artefact panel"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} tabIndex={0}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={end} onPointerCancel={end}
      onKeyDown={onKeyDown} onDoubleClick={() => setShare(DEFAULT_ARTEFACTS_SHARE, true)} />
  );
}
