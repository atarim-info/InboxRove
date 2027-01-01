import { describe, expect, it } from "vitest";
import { textParts } from "../src/links.js";

const linked = (text: string, label: string, url: string) => {
  const start = text.indexOf(label);
  return textParts(text, [{ start, end: start + label.length, url }]);
};

describe("textParts", () => {
  it("keeps each character, with and without links", () => {
    const text = "Open the page now.";
    expect(textParts(text, [])).toEqual([{ start: 0, text, link: null }]);
    expect(textParts("", [])).toEqual([]);
    const parts = linked(text, "the page", "https://shop.example.test/a");
    expect(parts.map((part) => part.text)).toEqual(["Open ", "the page", " now."]);
    expect(parts[1]?.link).toEqual({
      url: "https://shop.example.test/a",
      host: "shop.example.test",
      isFalse: false,
    });
  });

  it("names the website only when the text does not", () => {
    const url = "https://www.example.test/a";
    expect(linked("www.example.test/a", "www.example.test/a", url)[0]?.link?.host).toBeNull();
    expect(linked("bank.test", "bank.test", url)[0]?.link).toMatchObject({
      host: "example.test",
      isFalse: true,
    });
  });

  it("makes no link of an address that is not a website", () => {
    for (const url of ["javascript:alert(1)", "file:///etc/hosts", "no address"]) {
      expect(linked("Click", "Click", url)).toEqual([{ start: 0, text: "Click", link: null }]);
    }
  });
});
