import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROVIDER_PRESETS, type PresetTopic } from "../src/index.js";

const guide = readFileSync(new URL("../../../docs/providers.md", import.meta.url), "utf8");
const TOPICS: PresetTopic[] = ["connection", "connectionLimit", "pollInterval", "appPassword"];

describe("PROVIDER_PRESETS", () => {
  it("has the three providers of the MVP", () => {
    expect(PROVIDER_PRESETS.map(({ id, host }) => [id, host])).toEqual([
      ["gmail", "imap.gmail.com"],
      ["aol", "imap.aol.com"],
      ["mailcom", "imap.mail.com"],
    ]);
  });

  describe.each(PROVIDER_PRESETS)("$name", (preset) => {
    it("uses TLS from the first byte", () => {
      expect(preset).toMatchObject({ port: 993, security: "tls" });
    });

    it("stays below the known connection limit of the provider", () => {
      expect(preset.maxConnections).toBeGreaterThanOrEqual(1);
      expect(preset.maxConnections).toBeLessThan(preset.providerConnectionLimit ?? 5);
    });

    it("does not poll more often than the worker settings permit", () => {
      expect(preset.pollIntervalSeconds).toBeGreaterThanOrEqual(60);
    });

    it("tells the owner how to make an app password", () => {
      expect(preset.appPasswordSteps.length).toBeGreaterThan(1);
    });

    it.each(TOPICS)("has evidence for %s, or marks it as not verified", (topic) => {
      const evidence = preset.evidence[topic];
      if (evidence.status === "documented") {
        expect(new URL(evidence.source).protocol).toBe("https:");
        expect(evidence.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(guide).toContain(evidence.source);
      } else {
        expect(evidence.reason).not.toBe("");
      }
    });

    it("is in docs/providers.md", () => {
      expect(guide).toContain(`## ${preset.name}\n`);
      expect(guide).toContain(`\`${preset.host}\``);
    });
  });
});
