import { textParts } from "@inboxrove/client";
import type { MessageText } from "@inboxrove/api-types";
import { Fragment } from "react";

/**
 * Shows the text with its links. React makes each part a plain text, so code from the sender does
 * nothing. The sender also chooses the text of a link, so the real website is beside it.
 */
export function LinkedText({
  text,
  links,
}: {
  readonly text: string;
  readonly links: MessageText["links"];
}) {
  return textParts(text, links).map(({ start, text: label, link }) =>
    link ? (
      <Fragment key={start}>
        <a
          href={link.url}
          title={link.url}
          target="_blank"
          // The website must not get the address of this page, and it must not control this tab.
          rel="noopener noreferrer"
          className="text-primary underline"
        >
          {label}
        </a>
        {link.host !== null && (
          <bdi
            className={`text-xs ${link.isFalse ? "font-semibold text-error" : "text-muted-foreground"}`}
          >
            {link.isFalse ? ` (Careful: this opens ${link.host})` : ` (${link.host})`}
          </bdi>
        )}
      </Fragment>
    ) : (
      <Fragment key={start}>{label}</Fragment>
    ),
  );
}
