import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { MetricsRegistry, createLogger, createRequestId, withRequestId } from "../src/index.js";

function createMemoryDestination(): { stream: Writable; output: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });
  return { stream, output: () => chunks.join("") };
}

describe("structured logging and redaction", () => {
  it("redacts passwords, tokens, cursors, subjects, addresses, raw headers, snippets, and OAuth query strings", () => {
    const dest = createMemoryDestination();
    const logger = withRequestId(
      createLogger({ role: "api", level: "debug", destination: dest.stream }),
      createRequestId(),
    );

    const secrets = [
      "super-secret-app-password",
      "ya29.secret-oauth-token",
      "opaque-cursor-xyz",
      "Confidential Q4 Invoice",
      "alice.secret@example.test",
      "bob.secret@example.test",
      "X-Raw-Header: sensitive-header-value",
      "Private snippet body text",
      "oauth_code_999",
      "oauth_state_888",
    ];

    logger.info(
      {
        accountId: "acct-1",
        password: secrets[0],
        token: secrets[1],
        cursor: secrets[2],
        subject: secrets[3],
        from: secrets[4],
        address: secrets[5],
        rawHeaders: secrets[6],
        snippet: secrets[7],
        callbackUrl: `https://inboxrove.local/cb?code=${secrets[8]}&state=${secrets[9]}`,
        nested: {
          authorization: `Bearer ${secrets[1]}`,
          to: secrets[5],
        },
      },
      `Sync event for ${secrets[4]} with ?code=${secrets[8]}`,
    );

    const logged = dest.output();
    expect(logged).toContain("acct-1");
    expect(logged).toContain("requestId");
    for (const secret of secrets) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("bounded metrics registry", () => {
  it("renders Prometheus metrics without '@' in any label", () => {
    const metrics = new MetricsRegistry();
    metrics.incCounter("inboxrove_sync_runs_total", {
      role: "worker",
      connector: "imap",
      outcome: "ok",
    });
    metrics.setGauge("inboxrove_worker_heartbeat_timestamp_seconds", 1700000000, {
      role: "worker",
    });

    const rendered = metrics.renderPrometheus();
    expect(rendered).toContain(
      'inboxrove_sync_runs_total{connector="imap",outcome="ok",role="worker"} 1',
    );
    expect(rendered).not.toContain("@");
  });

  it("rejects '@' in metric label values and unapproved label keys", () => {
    const metrics = new MetricsRegistry();
    expect(() =>
      metrics.incCounter("inboxrove_sync_runs_total", {
        connector: "alice@example.test",
      }),
    ).toThrow(/@/);

    expect(() =>
      metrics.incCounter("inboxrove_sync_runs_total", {
        accountEmail: "alice",
      }),
    ).toThrow(/Unbounded metric label key/);
  });
});
