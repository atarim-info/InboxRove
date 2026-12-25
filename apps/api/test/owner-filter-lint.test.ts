import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const eslint = new ESLint({ cwd: root });

async function ruleIdsFor(code: string, filePath: string): Promise<(string | null)[]> {
  const [result] = await eslint.lintText(code, { filePath: `${root}${filePath}` });
  return result?.messages.map((message) => message.ruleId) ?? [];
}

const UNSCOPED = [
  'export const f = (db) => db.collection("mail_message").find({});',
  'export const f = (db) => db["collection"]("mail_message").find({});',
  "export const f = ({ collection }) => collection;",
  'export const f = (db) => db.command({ find: "mail_message" });',
  "export const f = (db) => db.aggregate([]);",
];

describe("Lint rule against database queries without an owner filter", () => {
  it.each(["apps/api/src/example.ts", "packages/db/src/example.ts"])(
    "rejects direct database access in %s",
    async (filePath) => {
      for (const code of UNSCOPED) {
        expect(await ruleIdsFor(code, filePath), code).toContain("no-restricted-syntax");
      }
    },
    30_000,
  );

  it("rejects the MongoDB driver in the API", async () => {
    const code = 'import { MongoClient } from "mongodb";\nexport const c = MongoClient;';
    expect(await ruleIdsFor(code, "apps/api/src/example.ts")).toContain("no-restricted-imports");
  });

  it("accepts an owner-scoped query", async () => {
    const code = 'export const f = (db) => ownerCollection(db, "mail_message", "a").find({});';
    const ruleIds = await ruleIdsFor(code, "apps/api/src/example.ts");
    expect(ruleIds).not.toContain("no-restricted-syntax");
  });
});
