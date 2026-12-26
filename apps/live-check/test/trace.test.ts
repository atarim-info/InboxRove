import { describe, expect, it } from "vitest";
import { findForbiddenCommands } from "../src/trace.js";

const PERMITTED = [
  "LOGIN",
  "EXAMINE",
  "STATUS",
  "UID SEARCH",
  "UID FETCH 1:* (UID FLAGS)",
  "UID FETCH 1,3:5 (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM MESSAGE-ID)] BODY.PEEK[TEXT]<0.2048>)",
  "CLOSE",
  "LOGOUT",
];

describe("findForbiddenCommands", () => {
  it("accepts the read-only commands", () => {
    expect(findForbiddenCommands(PERMITTED)).toEqual([]);
  });

  it.each([
    "SELECT",
    "UID STORE",
    "EXPUNGE",
    "LIST",
    "UID FETCH 1 (BODY[TEXT])",
    "UID FETCH 1 (UID RFC822)",
    "UID FETCH 1 (BODY.PEEK[TEXT]<0.9999>)",
    "UID FETCH 1 (BODY.PEEK[])",
  ])("finds %s", (command) => {
    expect(findForbiddenCommands([...PERMITTED, command])).toEqual([command]);
  });

  it("finds a CLOSE without an EXAMINE", () => {
    expect(findForbiddenCommands(["LOGIN", "CLOSE"])).toEqual(["CLOSE"]);
  });
});
