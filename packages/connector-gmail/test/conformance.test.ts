import {
  findForbiddenGmailRequests,
  runConformance,
  type ConformanceHarness,
} from "@inboxrove/connector-contract/testing";
import { describe, expect, it } from "vitest";
import { FakeGoogle } from "../../test-kit/src/index.js";
import { GmailConnector } from "../src/index.js";

const harness: ConformanceHarness = {
  findForbidden: findForbiddenGmailRequests,
  openMailbox: async () => {
    const google = new FakeGoogle();
    return {
      secret: google.refreshToken,
      connect: (refreshToken = google.refreshToken) =>
        new GmailConnector({
          clientId: google.clientId,
          clientSecret: google.clientSecret,
          secret: JSON.stringify({ refreshToken }),
          saveSecret: async () => undefined,
          fetch: google.fetch,
          timeoutMs: 500,
          // The speed has its own test.
          pace: { burst: 10_000, perMinute: 60_000 },
        }),
      deliver: async (mails) => google.deliver(mails),
      setUnread: async (key, unread) => google.setLabel(key, "UNREAD", unread),
      remove: async (key) => google.remove(key),
      startNewEpoch: async () => google.forgetHistory(),
      setSilent: async (silent) => {
        google.silent = silent;
      },
      trace: () => google.trace,
      close: async () => undefined,
    };
  },
};

describe("GmailConnector with the conformance suite", () => {
  it("passes all checks", async () => {
    const { passed, failures } = await runConformance(harness);
    expect(failures).toEqual([]);
    expect(passed).toHaveLength(21);
  });
});
