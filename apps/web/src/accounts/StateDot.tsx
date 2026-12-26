import type { Tone } from "./account-state.js";

const TONE_CLASSES: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
  muted: "bg-muted-foreground",
};

/** Only a decoration. Always show the state as words too. */
export function StateDot({ tone }: { readonly tone: Tone }) {
  return (
    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${TONE_CLASSES[tone]}`} />
  );
}
