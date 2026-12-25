import { expect, it } from "vitest";
import { authorName, cliState, cliTitle } from "./agents";

it("names a CLI and its model the same way with or without the catalog", () => {
  expect(cliTitle({ harness: "claude", model: "sonnet" })).toBe("Claude · Sonnet");
  expect(cliTitle({ harness: "codex", model: "gpt-6.2-sol" })).toBe("Codex · gpt-6.2-sol");
});

it("uses one word for each state of a CLI", () => {
  expect(cliState({ found: false, error: null, auth: "unknown" }).text).toBe("Not installed");
  expect(cliState({ found: true, error: "exited 1", auth: "signed_in" }).text).toBe("Needs a check");
  expect(cliState({ found: true, error: null, auth: "signed_out" }).text).toBe("Sign in");
  expect(cliState({ found: true, error: null, auth: "signed_in" }).text).toBe("Ready");
});

it("signs Everything with its name, not its alias", () => {
  expect(authorName("chief", "chief")).toBe("Everything");
  expect(authorName("maple", "chief")).toBe("maple");
  expect(authorName("maple", undefined)).toBe("maple");
});
