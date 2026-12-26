import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { errorText } from "../api/error-text.js";
import { Button, ErrorNote } from "./controls.js";

/** The top bar and the error line that all pages have. */
export function Shell({
  title,
  signOut,
  error,
  actions,
  children,
}: {
  /** The name of the page, for the browser tab and for screen readers. */
  readonly title: string;
  readonly signOut: () => Promise<void>;
  /** The error of the page, or null. */
  readonly error: unknown;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  const [signOutError, setSignOutError] = useState<unknown>(null);
  const shownError = signOutError ?? error;
  return (
    <div className="flex h-dvh flex-col">
      <title>{`${title} – InboxRove`}</title>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-sidebar px-3 py-2">
        <Link to="/" className="font-semibold">
          InboxRove
        </Link>
        <div className="flex items-center gap-2">
          {actions}
          <Button onClick={() => void signOut().catch(setSignOutError)}>Sign out</Button>
        </div>
      </header>
      {shownError !== null && (
        <div className="border-b border-border p-2">
          <ErrorNote>{errorText(shownError)}</ErrorNote>
        </div>
      )}
      {children}
    </div>
  );
}
