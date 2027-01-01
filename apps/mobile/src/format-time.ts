const isSameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();

/** A time for the list: the hour for today, and the day for all other days. */
export function formatListTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  return isSameDay(date, now)
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export const formatDateTime = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
