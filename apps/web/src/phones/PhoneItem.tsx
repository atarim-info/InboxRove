import type { Device } from "@inboxrove/api-types";
import { useState } from "react";
import { Button } from "../components/controls.js";
import { formatDateTime } from "../format-time.js";

export function PhoneItem({
  device,
  isSending,
  onBlock,
}: {
  readonly device: Device;
  readonly isSending: boolean;
  readonly onBlock: () => void;
}) {
  const [isAsking, setIsAsking] = useState(false);
  const { name, createdAt, lastSeenAt, expiresAt } = device;
  return (
    <li className="flex flex-col gap-2 rounded border border-border bg-card p-3 text-sm">
      <h2 className="font-semibold wrap-anywhere">{name}</h2>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">Last used</dt>
        <dd>{formatDateTime(lastSeenAt)}</dd>
        <dt className="text-muted-foreground">Connected</dt>
        <dd>{formatDateTime(createdAt)}</dd>
        <dt className="text-muted-foreground">Access ends</dt>
        <dd>{`${formatDateTime(expiresAt)}, if the phone is not used before`}</dd>
      </dl>
      {isAsking ? (
        <div className="flex flex-col gap-2 rounded border border-error p-3">
          <p>This phone can then read no mail. To use it again, scan a new code.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={isSending} onClick={onBlock}>
              Yes, block
            </Button>
            <Button autoFocus disabled={isSending} onClick={() => setIsAsking(false)}>
              Keep the phone
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button aria-label={`Block ${name}`} onClick={() => setIsAsking(true)}>
            Block
          </Button>
        </div>
      )}
    </li>
  );
}
