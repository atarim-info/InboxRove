import { describe, expect, it } from "vitest";
import { CommandPolicy, ForbiddenCommandError } from "../src/command-policy.js";

const atom = (value: string, rest: object = {}) => ({ type: "ATOM", value, ...rest });
const range = { type: "SEQUENCE", value: "1:5,9,12:*" };
const peek = (section: unknown[], partial?: number[]) => atom("BODY.PEEK", { section, partial });
const headerFields = (...names: string[]) =>
  peek([atom("HEADER.FIELDS"), names.map((name) => atom(name))]);

function check(command: string, attributes?: unknown): string {
  return new CommandPolicy().check(command, attributes);
}

describe("CommandPolicy", () => {
  it.each([
    "CAPABILITY",
    "ID",
    "LOGIN",
    "AUTHENTICATE",
    "ENABLE",
    "NAMESPACE",
    "EXAMINE",
    "STATUS",
    "UID SEARCH",
    "NOOP",
    "LOGOUT",
  ])("permits %s, and records only its name", (command) => {
    expect(check(command, [atom("private-value")])).toBe(command);
    expect(check(command.toLowerCase())).toBe(command);
  });

  it.each([
    "SELECT",
    "STORE",
    "UID STORE",
    "COPY",
    "UID COPY",
    "MOVE",
    "UID MOVE",
    "APPEND",
    "EXPUNGE",
    "UID EXPUNGE",
    "DELETE",
    "CREATE",
    "RENAME",
    "SUBSCRIBE",
    "UNSUBSCRIBE",
    "LIST",
    "LSUB",
    "FETCH",
    "SEARCH",
    "IDLE",
    "COMPRESS",
    "STARTTLS",
    "SETACL",
    "X-UNKNOWN",
    "",
  ])("refuses %j", (command) => {
    expect(() => check(command)).toThrow(ForbiddenCommandError);
    expect(() => check(command.toLowerCase())).toThrow(ForbiddenCommandError);
  });

  it("permits CLOSE one time after EXAMINE", () => {
    const policy = new CommandPolicy();
    expect(() => policy.check("CLOSE")).toThrow(ForbiddenCommandError);
    policy.check("EXAMINE", [atom("INBOX")]);
    expect(policy.check("CLOSE")).toBe("CLOSE");
    expect(() => policy.check("CLOSE")).toThrow(ForbiddenCommandError);
  });

  it("permits the fetch items on the list", () => {
    const items = [
      ...["UID", "FLAGS", "INTERNALDATE", "RFC822.SIZE", "ENVELOPE", "X-GM-MSGID"].map((name) =>
        atom(name),
      ),
      headerFields("Date", "Message-ID"),
      peek([atom("TEXT")], [0, 2048]),
      peek([atom("1")], [0, 2048]),
      peek([atom("TEXT")], [0, 32768]),
    ];
    expect(check("UID FETCH", [range, items])).toBe(
      "UID FETCH 1:5,9,12:* (UID FLAGS INTERNALDATE RFC822.SIZE ENVELOPE X-GM-MSGID " +
        "BODY.PEEK[HEADER.FIELDS (DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.2048> BODY.PEEK[1]<0.2048> BODY.PEEK[TEXT]<0.32768>)",
    );
    expect(check("UID FETCH", [range, atom("FLAGS")])).toBe("UID FETCH 1:5,9,12:* (FLAGS)");
  });

  it("permits the full text of one message only", () => {
    const query = [atom("UID"), peek([atom("TEXT")], [0, 524_288])];
    expect(check("UID FETCH", [{ type: "SEQUENCE", value: "12" }, query])).toBe(
      "UID FETCH 12 (UID BODY.PEEK[TEXT]<0.524288>)",
    );
    for (const value of ["1:5", "1,2", "*", "12:*"]) {
      const call = () => check("UID FETCH", [{ type: "SEQUENCE", value }, query]);
      expect(call).toThrow(ForbiddenCommandError);
    }
  });

  it.each<[string, unknown]>([
    ["BODY[]", atom("BODY", { section: [] })],
    ["BODY[HEADER.FIELDS]", { ...headerFields("DATE"), value: "BODY" }],
    ["BODY[TEXT] with a range", { ...peek([atom("TEXT")], [0, 2048]), value: "BODY" }],
    ["BINARY.PEEK[1]", { ...peek([atom("1")], [0, 2048]), value: "BINARY.PEEK" }],
    ["BODY", atom("BODY")],
    ["BODYSTRUCTURE", atom("BODYSTRUCTURE")],
    ["RFC822", atom("RFC822")],
    ["RFC822.TEXT", atom("RFC822.TEXT")],
    ["RFC822.HEADER", atom("RFC822.HEADER")],
    ["EMAILID", atom("EMAILID")],
    ["MODSEQ", atom("MODSEQ")],
    ["X-GM-LABELS", atom("X-GM-LABELS")],
    ["ALL", atom("ALL")],
    ["BODY.PEEK without a section", atom("BODY.PEEK")],
    ["BODY.PEEK[]", peek([])],
    ["BODY.PEEK[HEADER]", peek([atom("HEADER")])],
    ["BODY.PEEK[TEXT] without a range", peek([atom("TEXT")])],
    ["BODY.PEEK[TEXT] with a longer range", peek([atom("TEXT")], [0, 4096])],
    ["BODY.PEEK[TEXT] with an open range", peek([atom("TEXT")], [0])],
    ["BODY.PEEK[TEXT] with a later start", peek([atom("TEXT")], [2048, 2048])],
    ["BODY.PEEK[1] with the long range", peek([atom("1")], [0, 32768])],
    ["BODY.PEEK[TEXT] with another range", peek([atom("TEXT")], [0, 32769])],
    ["BODY.PEEK[2]", peek([atom("2")], [0, 2048])],
    ["BODY.PEEK[1] with a second part", peek([atom("1"), atom("2")], [0, 2048])],
    ["header fields without names", headerFields()],
    ["header fields that are not a list", peek([atom("HEADER.FIELDS"), atom("DATE")])],
    ["a header name with a bracket", headerFields("DATE)] BODY[TEXT")],
    ["header fields with a third part", peek([atom("HEADER.FIELDS"), [atom("DATE")], atom("1")])],
    ["header fields with a range", { ...headerFields("DATE"), partial: [0, 2048] }],
    ["a plain item with a section", atom("FLAGS", { section: [atom("TEXT")] })],
    ["a plain item with a range", atom("FLAGS", { partial: [0, 1] })],
    ["text that is not an atom", "FLAGS"],
  ])("refuses a fetch of %s", (_name, item) => {
    expect(() => check("UID FETCH", [range, item])).toThrow(ForbiddenCommandError);
    expect(() => check("UID FETCH", [range, [atom("UID"), item]])).toThrow(ForbiddenCommandError);
  });

  it.each<[string, unknown]>([
    ["no arguments", undefined],
    ["no items", [range]],
    ["an empty item list", [range, []]],
    ["a modifier", [range, atom("FLAGS"), [atom("CHANGEDSINCE"), atom("1")]]],
    ["an incorrect range", [atom("1 (BODY[])"), atom("FLAGS")]],
    ["a range that is not an atom", ["1", atom("FLAGS")]],
  ])("refuses a fetch with %s", (_name, attributes) => {
    expect(() => check("UID FETCH", attributes)).toThrow(ForbiddenCommandError);
  });

  it.each<[string, string, unknown]>([
    ["the command", "NOOP\r\nA1 EXPUNGE", undefined],
    ["an argument", "EXAMINE", [atom("INBOX\r\nA1 EXPUNGE")]],
    ["a nested argument", "UID SEARCH", [[atom("SUBJECT"), { type: "STRING", value: "a\nb" }]]],
    ["a buffer", "ID", [[Buffer.from("a\rb")]]],
  ])("refuses a line break in %s, and does not show it", (_name, command, attributes) => {
    expect(() => check(command, attributes)).toThrow(
      /^The IMAP command guard refused a command: a command with a line break$/,
    );
  });
});
