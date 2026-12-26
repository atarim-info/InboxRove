import type { TestServerMail } from "@inboxrove/test-kit";

export const USER = "owner@example.test";
export const PASSWORD = "fake-list-password";

export function mail(subject: string, minutesAgo: number, unread: boolean): TestServerMail {
  const receivedAt = new Date(Date.now() - minutesAgo * 60_000);
  return {
    headers: [
      "From: Ann Example <ann@example.test>",
      `To: ${USER}`,
      `Subject: ${subject}`,
      `Date: ${receivedAt.toUTCString().replace("GMT", "+0000")}`,
      "Content-Type: text/plain; charset=utf-8",
    ].join("\r\n"),
    body: `Text of ${subject}`,
    receivedAt,
    unread,
  };
}
