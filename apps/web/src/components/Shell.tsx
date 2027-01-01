import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { errorText } from "../api/error-text.js";
import { VERSION } from "../version.js";
import { ErrorNote } from "./controls.js";
import { NotifyTool } from "../tab/NotifyTool.js";
import { AccountsIcon, MessagesIcon, PhoneIcon, SignOutIcon } from "./icons.js";
import { ToolButton, ToolLink } from "./Toolbar.js";

/** The toolbar and the error line that all pages have. */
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
  /** The tools of the page. They come first in the toolbar. */
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  const [signOutError, setSignOutError] = useState<unknown>(null);
  const shownError = signOutError ?? error;
  return (
    <div className="flex h-dvh flex-col">
      <title>{`${title} – InboxRove`}</title>
      <header className="flex flex-wrap items-center gap-x-1 border-b border-bar-border bg-bar px-2 py-1 text-bar-foreground">
        <div className="px-2">
          <Link to="/" className="font-semibold">
            InboxRove
          </Link>
          <p className="text-[0.6875rem] leading-tight opacity-80">
            <span className="sr-only">Version </span>
            {VERSION}
          </p>
        </div>
        {actions}
        <ToolLink to="/" icon={<MessagesIcon />}>
          Messages
        </ToolLink>
        <ToolLink to="/accounts" icon={<AccountsIcon />}>
          Accounts
        </ToolLink>
        <ToolLink to="/phones" icon={<PhoneIcon />}>
          Phones
        </ToolLink>
        <NotifyTool />
        <span className="ml-auto">
          <ToolButton icon={<SignOutIcon />} onClick={() => void signOut().catch(setSignOutError)}>
            Sign out
          </ToolButton>
        </span>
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
