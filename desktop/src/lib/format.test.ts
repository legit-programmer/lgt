import { describe, expect, it } from "vitest";
import { splitArgs } from "../features/agents/AgentForm";
import { excerpt, bytes, clock, duration, middleTruncate, plainText, relativePaths, relativeTime, sentence, shortPath, tokens } from "./format";

describe("format", () => {
  it("formats durations, clocks, tokens and sizes like the design", () => {
    expect(duration(12)).toBe("<0.1s");
    expect(duration(100)).toBe("0.1s");
    expect(duration(48_000)).toBe("48s");
    expect(duration(112_000)).toBe("1m 52s");
    expect(clock(64_000)).toBe("1:04");
    expect(tokens(12_400)).toBe("12k");
    expect(tokens(3_100)).toBe("3.1k");
    expect(bytes(9_626)).toBe("9.4 KB");
  });

  it("shortens home paths and keeps both ends of long ones", () => {
    expect(shortPath(String.raw`C:\Users\sam\code\lgt`)).toBe("~/code/lgt");
    expect(middleTruncate("abcdefghijklmnopqrstuvwxyz", 11)).toBe("abcd…uvwxyz");
  });

  it("writes tool paths relative to the working directory", () => {
    const cwd = String.raw`C:\Users\sam\code\lgt`;
    expect(relativePaths(String.raw`C:\Users\sam\code\lgt\lgt\processes.py`, cwd)).toBe(String.raw`lgt\processes.py`);
    expect(relativePaths("c:/users/sam/code/lgt/README.md:14", cwd)).toBe("README.md:14");
    expect(relativePaths(String.raw`grep in C:\Users\sam\code\lgt`, cwd)).toBe("grep in .");
    expect(relativePaths(String.raw`C:\Users\sam\code\lgt-other\x`, cwd)).toBe(String.raw`~\code\lgt-other\x`);
    expect(relativePaths(String.raw`C:\Users\sam\AppData\x.json`, null)).toBe(String.raw`~\AppData\x.json`);
  });

  it("capitalizes weekdays in recency", () => {
    const now = new Date(2026, 9, 20, 12).getTime();
    const label = relativeTime(new Date(2026, 9, 17, 12).toISOString(), now);
    expect(label.charAt(0)).toBe(label.charAt(0).toUpperCase());
  });

  it("splits command lines into argv", () => {
    expect(splitArgs('--max-turns 40 --note "two words"')).toEqual(["--max-turns", "40", "--note", "two words"]);
  });
});

describe("plainText", () => {
  it("drops the marks and keeps the words", () => {
    expect(plainText("## Which sync library fits\n\nI'd take **the second one**, see [the notes](https://example.com) and `docs/a_b.md`."))
      .toBe("Which sync library fits\n\nI'd take the second one, see the notes and docs/a_b.md.");
    expect(plainText("- [x] Measure the size\n* Ask _twice_\n> quoted")).toBe("• Measure the size\n• Ask twice\nquoted");
    expect(plainText("| Phone | Result |\n|---|:-:|\n| Small | Pass |")).toBe("Phone · Result\n\nSmall · Pass");
    expect(plainText("```bash\nnpm install\n```")).toBe("npm install");
  });

  it("leaves ordinary text alone, even when an excerpt cuts a mark in half", () => {
    expect(plainText("2 * 3 * 4 is #1 and snake_case_name")).toBe("2 * 3 * 4 is #1 and snake_case_name");
    expect(plainText("Screenshots are in `shots/ti")).toBe("Screenshots are in shots/ti");
  });
});

it("starts a backend message with a capital", () => {
  expect(sentence("an agent already uses @maple")).toBe("An agent already uses @maple");
  expect(sentence("")).toBe("");
});

it("starts a search excerpt just before the first match", () => {
  const text = "We looked at the photo list and the notes before, and then the slow zoom came up again";
  expect(excerpt(text, "zoom slow")).toBe("…before, and then the slow zoom came up again");
  expect(excerpt("The slow zoom", "zoom")).toBe("The slow zoom");
  expect(excerpt(text, "elsewhere")).toBe(text);
});
