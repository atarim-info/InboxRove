import { describe, expect, it } from "vitest";
import { compareSnapshots, type MailboxSnapshot } from "../src/snapshot.js";

const COUNTS = { messages: 2, unseen: 1, uidNext: 3, uidValidity: "1" };
const snapshot = (
  flags: [number, string][] = [
    [1, "\\Seen"],
    [2, ""],
  ],
  counts: Partial<typeof COUNTS> = {},
): MailboxSnapshot => ({
  flags: new Map(flags),
  folders: new Map([["INBOX", { ...COUNTS, ...counts }]]),
});

describe("compareSnapshots", () => {
  it("finds no change in two equal snapshots", () => {
    expect(compareSnapshots(snapshot(), snapshot())).toEqual([]);
  });

  it("finds a changed flag, a missing message and a new message", () => {
    const after = snapshot([
      [1, ""],
      [3, ""],
    ]);
    expect(compareSnapshots(snapshot(), after)).toEqual([
      "Messages that are not in the Inbox now: 1.",
      "New messages in the Inbox: 1.",
      "Messages with different flags: 1.",
    ]);
  });

  it.each(["messages", "unseen", "uidNext"] as const)("finds a changed %s count", (key) => {
    expect(compareSnapshots(snapshot(), snapshot(undefined, { [key]: 9 }))).toEqual([
      `Folder INBOX: ${key} was ${COUNTS[key]} and is now 9.`,
    ]);
  });

  it("finds a folder that is missing", () => {
    const after = { ...snapshot(), folders: new Map() };
    expect(compareSnapshots(snapshot(), after)).toHaveLength(1);
  });
});
