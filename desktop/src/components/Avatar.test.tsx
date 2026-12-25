import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Agent } from "../api/types";
import { AgentAvatar } from "./Avatar";

afterEach(cleanup);

const agent = (seed: string) => ({ name: "Scout", hue: 3, avatar: { style: "ember", seed } }) as Agent;
const face = (container: HTMLElement) => container.querySelector("svg.ember")!;

it("draws a stable face from the stored seed, whatever style was stored", () => {
  const body = (seed: string, style = "ember") => {
    const { container } = render(<AgentAvatar agent={{ ...agent(seed), avatar: { style, seed } }} />);
    return face(container).querySelector(".ember-body > path")!.getAttribute("d");
  };
  expect(body("scout")).toBe(body("scout"));
  expect(body("scout")).toBe(body("scout", "lorelei"));
  expect(body("scout")).not.toBe(body("mason"));
});

it("moves only where the agent's state is given", () => {
  const { container, rerender } = render(<AgentAvatar agent={agent("scout")} />);
  expect(face(container).getAttribute("class")).toBe("ember");
  rerender(<AgentAvatar agent={agent("scout")} state="needs_you" />);
  expect(face(container).getAttribute("class")).toBe("ember ember--live ember--needs_you");
});

it("falls back to an initial for an agent that is gone", () => {
  const { container } = render(<AgentAvatar agent={undefined} />);
  expect(container.textContent).toBe("?");
});
