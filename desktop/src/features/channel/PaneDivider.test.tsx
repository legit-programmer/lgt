import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { clampShare, DEFAULT_ARTEFACTS_SHARE, useUi } from "../../store/ui";
import { PaneDivider } from "./PaneDivider";

function mount(width = 1200) {
  const container = document.createElement("div");
  container.getBoundingClientRect = () => ({ left: 0, right: width, width, top: 0, bottom: 800, height: 800, x: 0, y: 0, toJSON: () => ({}) });
  return render(<PaneDivider container={{ current: container }} />);
}

beforeEach(() => useUi.setState({ artefactsShare: DEFAULT_ARTEFACTS_SHARE }));
afterEach(cleanup);

it("keeps both panes at least 320px wide", () => {
  expect(clampShare(0.9, 1000)).toBeCloseTo(0.68);
  expect(clampShare(0.1, 1000)).toBeCloseTo(0.32);
  expect(clampShare(0.6, 500)).toBe(DEFAULT_ARTEFACTS_SHARE);
  expect(clampShare(Number.NaN, 1000)).toBe(DEFAULT_ARTEFACTS_SHARE);
});

it("resizes with the arrow keys and resets on double-click", () => {
  mount();
  const divider = screen.getByRole("separator", { name: "Resize the artefact panel" });
  fireEvent.keyDown(divider, { key: "ArrowLeft" });
  expect(useUi.getState().artefactsShare).toBeCloseTo(0.52);
  fireEvent.keyDown(divider, { key: "End" });
  expect(useUi.getState().artefactsShare).toBeCloseTo(320 / 1200);
  expect(localStorage.getItem("lgt.artefactsShare")).toBe((320 / 1200).toFixed(3));
  fireEvent.doubleClick(divider);
  expect(useUi.getState().artefactsShare).toBe(DEFAULT_ARTEFACTS_SHARE);
  expect(divider.getAttribute("aria-valuenow")).toBe("50");
});
