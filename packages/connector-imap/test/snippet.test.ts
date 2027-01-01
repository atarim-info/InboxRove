import { describe, expect, it } from "vitest";
import { readMessageText } from "@inboxrove/connector-contract";
import { extractSnippet, parseMessage, partTypes } from "../src/snippet.js";

const bytes = (text: string): Buffer => Buffer.from(text, "latin1");
const utf8 = (text: string): string => Buffer.from(text, "utf8").toString("latin1");
const snippet = (headers: string, body: string) => extractSnippet(bytes(headers), bytes(body));
const multipart = (type: string, ...parts: string[]): [string, string] => [
  `Content-Type: multipart/${type}; boundary="b=_1"\r\n`,
  `A text for old programs\r\n${parts.map((part) => `--b=_1\r\n${part}\r\n`).join("")}--b=_1--\r\n`,
];

describe("extractSnippet", () => {
  it.each([
    ["text without a header", "", "Hello  \r\n  there", "Hello there"],
    ["UTF-8 text without a charset", "", utf8("Grüße"), "Grüße"],
    [
      "quoted-printable",
      "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n",
      "Gr=C3=BC=\r\n=C3=9Fe =3D ok",
      "Grüße = ok",
    ],
    [
      "base64",
      'Content-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: BASE64\r\n',
      Buffer.from("Grüße aus Köln")
        .toString("base64")
        .replace(/(.{8})/g, "$1\r\n"),
      "Grüße aus Köln",
    ],
    [
      "another charset",
      "Content-Type: text/plain; charset=windows-1251\r\n",
      "\xcf\xf0\xe8\xe2\xe5\xf2",
      "Привет",
    ],
    ["an unknown charset", "Content-Type: text/plain; charset=x-none\r\n", "plain", "plain"],
    [
      "HTML",
      "Content-Type: text/html\r\n",
      "<html><head><title>T</title><style>p{color:red}</style></head><!-- no --><p>A &amp; B</p><p>&lt;c&gt;&nbsp;&#8364;&#x41;</p><script>x()</script>",
      "A & B <c> €A",
    ],
  ])("reads %s", (_name, headers, body, expected) => {
    expect(snippet(headers, body)).toBe(expected);
  });

  it("prefers the plain text part", () => {
    expect(
      snippet(
        ...multipart(
          "alternative",
          "Content-Type: text/html\r\n\r\n<p>From HTML</p>",
          "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nFrom =\r\ntext",
        ),
      ),
    ).toBe("From text");
  });

  it("uses the HTML part if the plain text is empty", () => {
    expect(
      snippet(
        ...multipart(
          "alternative",
          "Content-Type: text/plain\r\n\r\n \r\n",
          "Content-Type: text/html\r\n\r\n<p>From HTML</p>",
        ),
      ),
    ).toBe("From HTML");
  });

  it.each([
    ["no separator", "Content-Type: multipart/mixed\r\n"],
    ["no semicolon before it", 'Content-Type: multipart/mixed boundary="b=_1"\r\n'],
    ["a continued value", 'Content-Type: multipart/mixed; boundary*0="b="; boundary*1="_1"\r\n'],
    ["a wrong separator", "Content-Type: multipart/mixed; boundary=other\r\n"],
  ])("finds the separator in the text if the header has %s", (_name, headers) => {
    const [, body] = multipart("mixed", "Content-Type: text/plain\r\n\r\nHello -- there");
    expect(snippet(headers, body)).toBe("Hello -- there");
    expect(snippet(headers, body.replaceAll("\r\n", "\n"))).toBe("Hello -- there");
  });

  it("does not use each line with hyphens as a separator", () => {
    const headers = "Content-Type: multipart/mixed\r\n";
    for (const body of ["-- \r\nAnn", "--\r\nContent-Type: text/plain\r\n\r\nx", "--a\r\nText"]) {
      expect(snippet(headers, body)).toBeUndefined();
    }
  });

  it("uses the HTML part if there is no plain text", () => {
    expect(snippet(...multipart("mixed", "Content-Type: text/html\r\n\r\n<b>Only</b> HTML"))).toBe(
      "Only HTML",
    );
  });

  it("reads a multipart inside a multipart", () => {
    const inner = [
      'Content-Type: multipart/alternative;\r\n boundary="inner"',
      "",
      "--inner",
      "Content-Type: text/plain",
      "",
      "Inner text",
      "--inner--",
    ].join("\r\n");
    expect(snippet(...multipart("mixed", inner))).toBe("Inner text");
  });

  it("reads a part that has no end because of the size limit", () => {
    const [headers, body] = multipart("mixed", `\r\n${"word ".repeat(1_000)}`);
    expect(snippet(headers, body.slice(0, 2_048))).toMatch(/^word word /);
  });

  it("does not show an attachment or another file type", () => {
    expect(
      snippet(
        ...multipart(
          "mixed",
          "Content-Type: application/pdf\r\n\r\n%PDF-1.7",
          "Content-Type: text/plain\r\nContent-Disposition: attachment; filename=a.txt\r\n\r\nSecret",
        ),
      ),
    ).toBeUndefined();
    expect(snippet("Content-Type: application/pdf\r\n", "%PDF-1.7")).toBeUndefined();
  });

  it("returns nothing for an empty text", () => {
    expect(snippet("", "")).toBeUndefined();
    expect(snippet("Content-Type: text/html\r\n", "<style>p{color:red}")).toBeUndefined();
    expect(snippet("Content-Type: multipart/mixed\r\n", "no boundary")).toBeUndefined();
  });

  it("does not cut a character at the end of the bytes", () => {
    const text = Buffer.from("aé", "utf8").subarray(0, 2);
    expect(extractSnippet(Buffer.alloc(0), text)).toBe("a");
    expect(extractSnippet(bytes("Content-Type: text/plain; charset=utf-8\r\n"), text)).toBe("a");
  });

  it("limits the length and removes control characters", () => {
    const text = snippet("", `a\u0007b\u001b[31m ${"long ".repeat(100)}`) ?? "";
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text).not.toMatch(/\p{Cc}/u);
  });

  it("stays fast and does not throw for hostile text", () => {
    const start = performance.now();
    for (const text of ["<", "<!--", "&", "=", "--b=_1\r\n", "<style", "&#"]) {
      const body = text.repeat(2_048).slice(0, 2_048);
      for (const type of ["text/html", "text/plain", 'multipart/mixed; boundary="b=_1"']) {
        for (const encoding of ["base64", "quoted-printable", "7bit"]) {
          snippet(`Content-Type: ${type}\r\nContent-Transfer-Encoding: ${encoding}\r\n`, body);
        }
      }
    }
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe("parseMessage", () => {
  const read = ([headers, body]: [string, string], isCut = false) =>
    readMessageText(parseMessage(bytes(headers), bytes(body), isCut));

  it("reads the text parts, and leaves the attachments out", () => {
    const message = multipart(
      "mixed",
      "Content-Type: text/plain\r\n\r\nFirst\r\nline",
      "Content-Type: text/plain\r\nContent-Disposition: attachment\r\n\r\nFile",
      "Content-Type: text/html\r\n\r\n<p>Last</p>",
    );
    expect(read(message)).toEqual({ text: "First\nline\n\nLast", isCut: false, links: [] });
  });

  it("reads a message whose lines end with LF only", () => {
    const [headers, body] = multipart(
      "alternative",
      "Content-Type: text/plain\r\n\r\nFirst\r\nline",
      "Content-Type: text/html\r\n\r\n<p>HTML</p>",
    );
    const withLf = (text: string) => text.replaceAll("\r\n", "\n");
    expect(read([headers, withLf(body)])).toEqual({ text: "First\nline", isCut: false, links: [] });
    expect(snippet(withLf(headers), withLf(body))).toBe("First line");
  });

  it("describes a message without its content", () => {
    const [headers, body] = multipart(
      "mixed",
      "Content-Type: image/png; name=private.png\r\n\r\nPNG",
      "Content-Type: private words\r\n\r\nText",
    );
    expect(partTypes(parseMessage(bytes(headers), bytes(body)))).toEqual([
      "multipart/mixed",
      "image/png",
      "other",
    ]);
  });

  it("tells that the text is cut only when the cut is in the text", () => {
    const [headers, body] = multipart(
      "mixed",
      "Content-Type: text/plain\r\n\r\nText",
      "Content-Type: image/png\r\n\r\nPNG",
    );
    expect(read([headers, body.slice(0, -10)], true)).toEqual({
      text: "Text",
      isCut: false,
      links: [],
    });
    const start = body.slice(0, body.indexOf("Text") + 2);
    expect(read([headers, start], true)).toEqual({ text: "Te", isCut: true, links: [] });
  });
});
