const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Shows a time from the API in the time zone and the form of the browser. */
export const formatDateTime = (iso: string): string => DATE_TIME.format(new Date(iso));
