const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** Shows a time from the API in the time zone and the form of the browser. */
export const formatDateTime = (iso: string): string => DATE_TIME.format(new Date(iso));

/** The time for a message from today, and the day for an older one. */
export function formatShortTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  return (date.toDateString() === now.toDateString() ? TIME : DAY).format(date);
}
