import type { MessageText } from "@inboxrove/api-types";

/** Returns undefined for each address that a click must not open. The server checks this too. */
function hostOf(url: string): string | undefined {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? withoutWww(hostname) : undefined;
  } catch {
    return undefined;
  }
}

const withoutWww = (host: string): string => host.toLowerCase().replace(/^www\./, "");

/** The website that the text of a link names, or undefined for normal words. */
function namedHost(label: string): string | undefined {
  const match = /^\s*(?:https?:\/\/)?([^/?#\s]+\.[^/?#\s]{2,})(?:[/?#]\S*)?\s*$/i.exec(label);
  return match?.[1] && withoutWww(match[1]);
}

export interface TextPart {
  /** The position in the text. */
  readonly start: number;
  readonly text: string;
  /** Null for normal text. */
  readonly link: {
    readonly url: string;
    /** The real website. Null when the text names it already. */
    readonly host: string | null;
    /** True when the text names another website than the link opens. */
    readonly isFalse: boolean;
  } | null;
}

/**
 * Cuts a text into normal text and links. The sender also chooses the text of a link, so the
 * caller must show `host` beside it.
 */
export function textParts(text: string, links: MessageText["links"]): TextPart[] {
  const parts: TextPart[] = [];
  let position = 0;
  const add = (end: number, link: TextPart["link"]) => {
    if (end > position) parts.push({ start: position, text: text.slice(position, end), link });
    position = end;
  };
  for (const { start, end, url } of links) {
    add(start, null);
    const host = hostOf(url);
    const named = namedHost(text.slice(start, end));
    const isFalse = named !== undefined && named !== host && !host?.endsWith(`.${named}`);
    add(end, host === undefined ? null : { url, host: named === host ? null : host, isFalse });
  }
  add(text.length, null);
  return parts;
}
