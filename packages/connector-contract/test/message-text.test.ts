import { describe, expect, it } from "vitest";
import { TEXT_LIMIT, readMessageText, type MailPart } from "../src/index.js";

const part = (type: string, text: string, fields: Partial<MailPart> = {}): MailPart => ({
  type,
  isAttachment: false,
  parts: [],
  read: () => text,
  ...fields,
});
const group = (type: string, ...parts: MailPart[]) => part(`multipart/${type}`, "", { parts });
const plain = (text: string) => readMessageText(part("text/plain", text)).text;
const html = (text: string) => readMessageText(part("text/html", text)).text;

describe("readMessageText", () => {
  it("keeps the lines of plain text, and at most one empty line", () => {
    expect(plain("Hello,\r\n\r\n\r\n\r\n  - one  \r\n  - two\r\n\r\n")).toBe(
      "Hello,\n\n  - one\n  - two",
    );
  });

  it("removes control characters, invisible characters and changes of the direction", () => {
    expect(plain("a\u0007\u001b[31mb\u202Egnp\u00AD\u200B\u034F\tc")).toBe("a[31mbgnp\tc");
    expect(plain("\ud83d")).toBe("");
  });

  it.each([
    ["lines", "one<br>two<br><br>three", "one\ntwo\n\nthree"],
    [
      "blocks",
      "<div>a</div>\n<div>b</div><div><br></div><div>c<br></div><div>d</div>",
      "a\nb\n\nc\nd",
    ],
    ["paragraphs", "<h1>T</h1><p>a\n b</p><p>c</p>", "T\n\na b\n\nc"],
    ["lists", "<ul><li>a</li><li>b</li></ul>", "• a\n• b"],
    ["tables", "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>", "a b\nc"],
    ["preformatted text", "<pre>a\nb</pre>", "a\nb"],
    [
      "characters",
      "&copy; &Eacute;&eacute; &ndash; &rsquo;&nbsp;&#8364;&#x41; &amp;lt; &unknown; &#xD800;",
      "© Éé – ’ €A &lt; &unknown;",
    ],
    ["hidden code", "<style>p{}</style><script>x()</script><!-- no --><b>yes</b>", "yes"],
    ["text that looks like code", "&lt;script&gt;x&lt;/script&gt;", "<script>x</script>"],
  ])("reads the %s of HTML", (_name, input, expected) => {
    expect(html(input)).toBe(expected);
  });

  it("prefers plain text, but not a short text that only replaces the HTML", () => {
    const long = "word ".repeat(200).trim();
    const both = (text: string, code: string) =>
      readMessageText(group("alternative", part("text/plain", text), part("text/html", code))).text;
    expect(both("Plain text", "<p>HTML text</p>")).toBe("Plain text");
    expect(both(" ", "<p>HTML text</p>")).toBe("HTML text");
    expect(both("Open this in a browser", `<p>${long}</p>`)).toBe(long);
  });

  it("joins the texts between attachments, and leaves the attachments out", () => {
    const message = group(
      "mixed",
      group("related", part("text/plain", "First"), part("image/png", "PNG")),
      part("text/plain", "secret file", { isAttachment: true }),
      part("message/rfc822", "other message"),
      part("text/plain", "Last"),
    );
    expect(readMessageText(message)).toEqual({ text: "First\n\nLast", isCut: false });
  });

  it("tells that the text is not complete", () => {
    const long = readMessageText(part("text/plain", "x".repeat(TEXT_LIMIT + 1)));
    expect(long).toMatchObject({ isCut: true });
    expect(long.text).toHaveLength(TEXT_LIMIT);
    expect(readMessageText(part("text/plain", "x", { isCut: true })).isCut).toBe(true);
  });

  it("is fast for difficult input", () => {
    const startedAt = performance.now();
    for (const text of ["<", " ", "\n", "<!--", "<pre>", "&", "<style>", "\u0001 "]) {
      html(text.repeat(100_000));
      plain(`${text.repeat(100_000)}x`);
    }
    expect(performance.now() - startedAt).toBeLessThan(5_000);
  });
});
