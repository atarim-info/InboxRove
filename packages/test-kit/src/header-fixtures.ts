/** One raw header block, and the fields that a connector must make from it. */
export interface HeaderFixture {
  readonly name: string;
  /** Each character is one byte. */
  readonly raw: string;
  readonly expected: {
    readonly from?: string;
    readonly to?: string;
    readonly subject?: string;
    readonly messageId?: string;
    /** An ISO date from the Date header, or "fallback" for the date of the mail server. */
    readonly date?: string;
  };
}

/** The date of the mail server (INTERNALDATE) for every fixture. */
export const FIXTURE_INTERNAL_DATE = new Date("2026-11-10T12:00:05Z");

const DATE = "Tue, 10 Nov 2026 12:00:00 +0000";

function bytes(text: string): string {
  return Buffer.from(text, "utf8").toString("latin1");
}

function subject(name: string, value: string, expected: string): HeaderFixture {
  return {
    name,
    raw: `Subject: ${value}\r\nDate: ${DATE}\r\n\r\n`,
    expected: { subject: expected },
  };
}

function date(name: string, value: string, expected: string): HeaderFixture {
  return { name, raw: `Subject: date\r\nDate: ${value}\r\n\r\n`, expected: { date: expected } };
}

const MANY_RECIPIENTS = Array.from({ length: 500 }, (_, i) => `person${i}@example.test`);

export const HEADER_FIXTURES: readonly HeaderFixture[] = [
  // Complete and missing fields
  {
    name: "a simple message",
    raw: `From: Ann Example <ann@sender.test>\r\nTo: alice@example.test\r\nSubject: Hello\r\nDate: ${DATE}\r\nMessage-ID: <one@sender.test>\r\n\r\n`,
    expected: {
      from: "Ann Example <ann@sender.test>",
      to: "alice@example.test",
      subject: "Hello",
      messageId: "<one@sender.test>",
      date: "2026-11-10T12:00:00.000Z",
    },
  },
  { name: "no data", raw: "", expected: { from: "", to: "", subject: "", date: "fallback" } },
  { name: "only an empty line", raw: "\r\n", expected: { subject: "", date: "fallback" } },
  {
    name: "field names in other letter cases",
    raw: "FROM: a@sender.test\r\nsubject: lower\r\nmessage-id: <x@y.test>\r\n\r\n",
    expected: { from: "a@sender.test", subject: "lower", messageId: "<x@y.test>" },
  },
  {
    name: "a space before the colon",
    raw: "Subject : old style\r\n\r\n",
    expected: { subject: "old style" },
  },
  {
    name: "lines that end with LF only",
    raw: "From: a@sender.test\nSubject: one\n two\n\n",
    expected: { from: "a@sender.test", subject: "one two" },
  },
  {
    name: "a line without a colon",
    raw: "this is not a header\r\nSubject: after\r\n\r\n",
    expected: { subject: "after" },
  },
  {
    name: "two Subject fields",
    raw: "Subject: first\r\nSubject: second\r\n\r\n",
    expected: { subject: "first" },
  },
  {
    name: "a field name inside a value",
    raw: "X-Note: Subject: wrong\r\nSubject: right\r\n\r\n",
    expected: { subject: "right" },
  },
  {
    name: "text after the empty line",
    raw: "From: a@sender.test\r\n\r\nSubject: this is body text\r\n",
    expected: { from: "a@sender.test", subject: "" },
  },
  {
    name: "a folded recipient list",
    raw: "To: a@example.test,\r\n\tb@example.test,\r\n  c@example.test\r\n\r\n",
    expected: { to: "a@example.test, b@example.test, c@example.test" },
  },

  // Encoded words (RFC 2047)
  subject("UTF-8, B encoding", "=?UTF-8?B?0J/RgNC40LLQtdGC?=", "Привет"),
  subject("UTF-8, Q encoding", "=?utf-8?q?Caf=C3=A9_open?=", "Café open"),
  subject("ISO-8859-1, Q encoding", "=?ISO-8859-1?Q?M=FCller?=", "Müller"),
  subject("Windows-1255 Hebrew", "=?windows-1255?B?+ezl7Q==?=", "שלום"),
  subject("Shift_JIS", "=?Shift_JIS?B?k/qWew==?=", "日本"),
  subject("ISO-2022-JP", "=?ISO-2022-JP?B?GyRCRnxLXBsoQg==?=", "日本"),
  subject("GB2312", "=?GB2312?B?xOO6ww==?=", "你好"),
  subject("KOI8-R", "=?KOI8-R?B?8NLJ18XU?=", "Привет"),
  subject("plain text around an encoded word", "Re: =?UTF-8?Q?caf=C3=A9?= today", "Re: café today"),
  subject(
    "two encoded words with a space between them",
    "=?UTF-8?Q?one?= =?UTF-8?Q?two?=",
    "onetwo",
  ),
  subject("two folded encoded words", "=?UTF-8?Q?one_?=\r\n =?UTF-8?Q?two?=", "one two"),
  subject("a character in two encoded words", "=?UTF-8?B?w4PD?= =?UTF-8?B?qQ==?=", "Ãé"),
  subject("a language tag", "=?UTF-8*en?Q?hello?=", "hello"),
  subject("an encoded emoji", "=?UTF-8?B?8J+agA==?=", "🚀"),

  // Defective encoded words
  subject("an unknown charset", "=?x-unknown?Q?plain_text?=", "plain text"),
  subject("an unknown encoding letter", "=?UTF-8?X?abc?=", "=?UTF-8?X?abc?="),
  subject("an encoded word without its end", "=?UTF-8?B?0J/R", "=?UTF-8?B?0J/R"),
  subject("incorrect hex digits", "=?UTF-8?Q?a=ZZb?=", "a=ZZb"),
  subject("incorrect UTF-8 bytes", "=?UTF-8?Q?a=FFb?=", "a\uFFFDb"),
  subject("an encoded line break", "=?UTF-8?Q?a=0D=0ABcc:_x?=", "a Bcc: x"),
  subject("raw UTF-8 bytes", bytes("Résumé – שלום"), "Résumé – שלום"),
  subject("raw Windows-1252 bytes", "caf\u00e9 \u0093ok\u0094", "café “ok”"),

  // Control characters, markup and length
  subject("control characters", "bell\u0007 nul\u0000 esc\u001b[31m", "bell nul esc [31m"),
  subject("a right-to-left override", bytes("safe\u202Egpj.exe"), "safegpj.exe"),
  subject("HTML, which stays text", "<script>alert(1)</script>", "<script>alert(1)</script>"),
  subject("many spaces", "a      b\t\tc", "a b c"),
  subject("a very long subject", "x".repeat(20_000), "x".repeat(500)),
  subject("an emoji at the length limit", bytes(`${"x".repeat(499)}🚀`), "x".repeat(499)),
  {
    name: "500 recipients",
    raw: `To: ${MANY_RECIPIENTS.join(",\r\n ")}\r\n\r\n`,
    expected: { to: MANY_RECIPIENTS.join(", ").slice(0, 1_000).trim() },
  },
  {
    name: "an encoded sender name",
    raw: "From: =?UTF-8?B?Sm9zw6k=?= <jose@sender.test>\r\n\r\n",
    expected: { from: "José <jose@sender.test>" },
  },

  // Dates
  date("a date with an offset", "Tue, 10 Nov 2026 14:00:00 +0200", "2026-11-10T12:00:00.000Z"),
  date("a date without a weekday", "10 Nov 2026 12:00:00 +0000", "2026-11-10T12:00:00.000Z"),
  date("a date without seconds", "Tue, 10 Nov 2026 12:00 +0000", "2026-11-10T12:00:00.000Z"),
  date("a zone name", "Tue, 10 Nov 2026 07:00:00 EST", "2026-11-10T12:00:00.000Z"),
  date("a comment", "Tue, 10 Nov 2026 12:00:00 +0000 (UTC)", "2026-11-10T12:00:00.000Z"),
  date("a two-digit year", "10 Nov 26 12:00:00 GMT", "2026-11-10T12:00:00.000Z"),
  date("text that is not a date", "Not-A-Valid-Date 99 XYZ 2099", "fallback"),
  date("a day that does not exist", "Tue, 31 Nov 2026 12:00:00 +0000", "fallback"),
  date("an hour that does not exist", "Tue, 10 Nov 2026 25:00:00 +0000", "fallback"),
  date("an empty date", "", "fallback"),
  date("a date far in the future", "Tue, 10 Nov 2099 12:00:00 +0000", "fallback"),
  date("a date far in the past", "Thu, 01 Jan 1970 00:00:00 +0000", "fallback"),
];
