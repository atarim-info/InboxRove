import { Button } from "../components/controls.js";

/** Tells which mailboxes got new messages. It stays until the owner closes it. */
export function NewMailNotice({
  text,
  onClose,
}: {
  /** Null when there is nothing to tell. */
  readonly text: string | null;
  readonly onClose: () => void;
}) {
  return (
    // A screen reader reads a change only in an area that exists already.
    <div role="status" aria-label="New mail" className="fixed right-4 bottom-10 z-20 max-w-sm">
      {text !== null && (
        <div className="ml-4 flex items-start gap-3 rounded-lg border border-field bg-card p-3 text-sm shadow-lg">
          <p className="min-w-0 wrap-anywhere">
            <strong>New mail: </strong>
            {text}
          </p>
          <Button onClick={onClose}>Close</Button>
        </div>
      )}
    </div>
  );
}
