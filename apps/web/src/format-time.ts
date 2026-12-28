const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const LIST_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

/** Shows a time from the API in the time zone and the form of the browser. */
export const formatDateTime = (iso: string): string => DATE_TIME.format(new Date(iso));

/** The same with a short date, for a column of the list. */
export const formatListTime = (iso: string): string => LIST_TIME.format(new Date(iso));
