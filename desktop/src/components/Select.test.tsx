import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddMenu, Select } from "./Select";

afterEach(cleanup);

const options = [{ value: "a", label: "Ash", detail: "claude" }, { value: "b", label: "Birch" }];

it("names the choice, marks it in the menu and reports only a change", async () => {
  const change = vi.fn();
  render(<><label htmlFor="tree">Tree</label><Select id="tree" label="Tree" value="a" options={options} placeholder="Choose a tree" onChange={change} /></>);
  const trigger = screen.getByRole("button", { name: "Tree: Ash" });
  expect(screen.getByLabelText("Tree")).toBe(trigger);
  fireEvent.keyDown(trigger, { key: "Enter" });
  const ash = await screen.findByRole("menuitemradio", { name: /Ash/ });
  expect(ash.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(ash);
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Birch" }));
  expect(change).toHaveBeenCalledWith("b");
});

it("shows the placeholder while nothing listed is chosen", () => {
  render(<Select id="tree" label="Tree" value="gone" options={options} placeholder="Choose a tree" disabled onChange={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Tree: Choose a tree" })).toHaveProperty("disabled", true);
});

it("adds a listed thing without keeping a value", async () => {
  const add = vi.fn();
  render(<AddMenu label="Add a tree" options={options} onAdd={add} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Add a tree" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Birch" }));
  expect(add).toHaveBeenCalledWith("b");
  expect(screen.getByRole("button", { name: "Add a tree" })).toBeTruthy();
});
