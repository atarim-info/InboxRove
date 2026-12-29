import type { Message } from "@inboxrove/api-types";
import { StarIcon } from "../components/icons.js";

/** Marks a message as important, in InboxRove only. */
export function StarButton({
  message,
  describedBy,
  onChange,
}: {
  readonly message: Message;
  /** The ID of the element with the subject. */
  readonly describedBy: string;
  readonly onChange: (message: Message, isImportant: boolean) => void;
}) {
  const { isImportant } = message;
  return (
    <button
      type="button"
      aria-label="Important"
      aria-describedby={describedBy}
      aria-pressed={isImportant}
      title={isImportant ? "Remove the star" : "Mark as important"}
      onClick={() => onChange(message, !isImportant)}
      className="flex w-7 shrink-0 cursor-pointer items-center justify-center self-stretch"
    >
      <StarIcon isOn={isImportant} />
    </button>
  );
}
