import type { Operations } from "@inboxrove/api-types";
import { useEffect, useState } from "react";
import { Button } from "../components/controls.js";
import { QrCode } from "./QrCode.js";

export type PairingCode = Operations["createPairingCode"]["response"];

const POLL_MS = 3_000;

/** Shows the QR code until a phone uses it, or until it is too old. */
export function ConnectPhone({
  pairing: { url, code, expiresAt },
  onPoll,
  onNewCode,
  onCancel,
}: {
  readonly pairing: PairingCode;
  /** Loads the list of the phones again. */
  readonly onPoll: () => void;
  readonly onNewCode: () => void;
  readonly onCancel: () => void;
}) {
  const [isOld, setIsOld] = useState(false);
  useEffect(() => {
    if (isOld) return;
    const timer = setInterval(() => {
      if (Date.now() >= Date.parse(expiresAt)) setIsOld(true);
      else onPoll();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [expiresAt, isOld, onPoll]);

  return (
    <section
      aria-label="Connect a phone"
      className="flex flex-col gap-3 rounded border border-border p-3 text-sm"
    >
      {isOld ? (
        <p role="status">This code is too old. Make a new one.</p>
      ) : (
        <>
          <ol className="list-decimal pl-5">
            <li>Open the InboxRove app on your phone.</li>
            <li>Select &quot;Scan the code&quot;.</li>
            <li>Point the camera at this code.</li>
          </ol>
          <QrCode text={JSON.stringify({ v: 1, url, code })} label="QR code for your phone" />
          <p>
            The code works one time, for 5 minutes. Show it to nobody. The phone that scans it can
            read your mail.
          </p>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {isOld && (
          <Button isPrimary onClick={onNewCode}>
            Make a new code
          </Button>
        )}
        <Button onClick={onCancel}>Close</Button>
      </div>
    </section>
  );
}
