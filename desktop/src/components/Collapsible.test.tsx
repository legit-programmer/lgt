import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Collapsible } from "./Collapsible";

let contentHeight = 0;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => contentHeight);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("collapses long content behind Show more and expands to its full height", () => {
  contentHeight = 900;
  const { container } = render(<Collapsible><p>Long message</p></Collapsible>);
  const box = container.querySelector(".fv-collapsible") as HTMLElement;
  expect(box.classList.contains("is-collapsed")).toBe(true);
  expect(box.style.maxHeight).toBe("300px");
  fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
  expect(box.classList.contains("is-collapsed")).toBe(false);
  expect(box.style.maxHeight).toBe("900px");
  expect(screen.getByRole("button", { name: /Show less/ }).getAttribute("aria-expanded")).toBe("true");
});

it("leaves content a little over the cap alone", () => {
  contentHeight = 340;
  const { container } = render(<Collapsible><p>Medium message</p></Collapsible>);
  expect(container.querySelector(".is-collapsed")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});
