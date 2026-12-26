/** A limit for damaged text. One window has much fewer UIDs. */
const MAX_UIDS = 100_000;

/** Writes UIDs in the short form of IMAP, for example `1:3,5`. */
export function formatUids(uids: readonly number[]): string {
  const ranges: [number, number][] = [];
  for (const uid of [...uids].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && uid === last[1] + 1) last[1] = uid;
    else ranges.push([uid, uid]);
  }
  return ranges.map(([first, end]) => (first === end ? `${first}` : `${first}:${end}`)).join(",");
}

/** Reads the text of `formatUids()`. The UIDs are in ascending order. */
export function parseUids(text: string): number[] {
  if (text === "") return [];
  const uids: number[] = [];
  for (const range of text.split(",")) {
    const match = /^(\d{1,10})(?::(\d{1,10}))?$/.exec(range);
    const first = Number(match?.[1]);
    const last = Number(match?.[2] ?? first);
    if (!match || first < 1 || last < first || uids.length + last - first >= MAX_UIDS) {
      throw new RangeError("The UID range is not valid");
    }
    for (let uid = first; uid <= last; uid += 1) uids.push(uid);
  }
  return uids;
}
