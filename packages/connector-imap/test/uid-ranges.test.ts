import { describe, expect, it } from "vitest";
import { formatUids, parseUids } from "../src/uid-ranges.js";

describe("UID ranges", () => {
  it.each([
    ["", []],
    ["7", [7]],
    ["1:3,5,8:9", [1, 2, 3, 5, 8, 9]],
  ])("writes and reads %j", (text, uids) => {
    expect(formatUids(uids)).toBe(text);
    expect(parseUids(text)).toEqual(uids);
  });

  it("sorts the UIDs", () => {
    expect(formatUids([5, 1, 2])).toBe("1:2,5");
  });

  it.each(["x", "1:", "3:1", "0", "1,,2", "1:99999999", "1:*"])("refuses %j", (text) => {
    expect(() => parseUids(text)).toThrow(RangeError);
  });
});
