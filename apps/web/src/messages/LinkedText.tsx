import type { MessageText } from "@inboxrove/api-types";
import { Fragment } from "react";

type Link = MessageText["links"][number];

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

/**
 * Shows the text with its links. React makes each part a plain text, so code from the sender does
 * nothing. The sender also chooses the text of a link, so the real website is beside it.
 */
export function LinkedText({
  text,
  links,
}: {
  readonly text: string;
  readonly links: readonly Link[];
}) {
  let position = 0;
  const parts = links.map((link) => {
    const before = text.slice(position, link.start);
    position = link.end;
    return (
      <Fragment key={link.start}>
        {before}
        <TextLink label={text.slice(link.start, link.end)} url={link.url} />
      </Fragment>
    );
  });
  return (
    <>
      {parts}
      {text.slice(position)}
    </>
  );
}

function TextLink({ label, url }: { readonly label: string; readonly url: string }) {
  const host = hostOf(url);
  if (!host) return label;
  const named = namedHost(label);
  const isFalse = named !== undefined && named !== host && !host.endsWith(`.${named}`);
  return (
    <>
      <a
        href={url}
        title={url}
        target="_blank"
        // The website must not get the address of this page, and it must not control this tab.
        rel="noopener noreferrer"
        className="text-primary underline"
      >
        {label}
      </a>
      {named !== host && (
        <bdi
          className={`text-xs ${isFalse ? "font-semibold text-error" : "text-muted-foreground"}`}
        >
          {isFalse ? ` (Careful: this opens ${host})` : ` (${host})`}
        </bdi>
      )}
    </>
  );
}
