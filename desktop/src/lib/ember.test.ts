import { expect, it } from "vitest";
import { EMBER_SHAPES, emberTraits, freshSeeds, shapeOf } from "./ember";

it("draws the same shape for a seed as the backend expects", () => {
  // The same pairs are in tests/test_store_contracts.py.
  expect(["scout", "mason", "a~1", "01JFZ0"].map(shapeOf)).toEqual([5, 1, 5, 0]);
  expect(emberTraits("scout")).toEqual(emberTraits("scout"));
});

it("offers new agents faces whose shapes nobody has yet", () => {
  const taken = ["scout", "mason"];
  const offered = freshSeeds(4, taken);
  expect(new Set([...taken, ...offered].map(shapeOf)).size).toBe(6);
  // Past eight agents shapes repeat, but as rarely as possible.
  const crew = freshSeeds(EMBER_SHAPES.length * 2, []);
  for (let shape = 0; shape < EMBER_SHAPES.length; shape++) {
    expect(crew.filter((seed) => shapeOf(seed) === shape)).toHaveLength(2);
  }
});
