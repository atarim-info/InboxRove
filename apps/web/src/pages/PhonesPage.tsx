import type { ApiClient } from "@inboxrove/client";
import { useCallback, useState } from "react";
import { Button } from "../components/controls.js";
import { Shell } from "../components/Shell.js";
import { ConnectPhone, type PairingCode } from "../phones/ConnectPhone.js";
import { PhoneItem } from "../phones/PhoneItem.js";
import { useVisibleRefresh } from "../refresh/use-visible-refresh.js";

/** A shown code, and the phones from before it. So the page sees which phone is new. */
interface Pairing {
  readonly code: PairingCode;
  readonly knownIds: readonly string[];
}

export function PhonesPage({
  api,
  signOut,
}: {
  readonly api: ApiClient;
  readonly signOut: () => Promise<void>;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => (await api.request("listDevices", { signal })).devices,
    [api],
  );
  const { data, error: loadError, refreshNow, reload } = useVisibleRefresh(load);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [connectedName, setConnectedName] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [isSending, setIsSending] = useState(false);

  const added = pairing && data?.find(({ id }) => !pairing.knownIds.includes(id));
  if (added) {
    setPairing(null);
    setConnectedName(added.name);
  }

  const run = async (send: () => Promise<void>) => {
    setIsSending(true);
    setError(null);
    setConnectedName(null);
    try {
      await send();
    } catch (err) {
      setError(err);
    } finally {
      setIsSending(false);
    }
  };
  const makeCode = () =>
    run(async () => {
      const { devices } = await api.request("listDevices");
      const code = await api.request("createPairingCode");
      setPairing({ code, knownIds: devices.map(({ id }) => id) });
    });
  const block = (id: string) =>
    run(async () => {
      try {
        await api.request("deleteDevice", { params: { id } });
      } finally {
        reload();
      }
    });

  return (
    <Shell title="Phones" signOut={signOut} error={error ?? loadError}>
      <main className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex max-w-xl flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-lg font-semibold">Phones</h1>
            {!pairing && (
              <Button isPrimary disabled={isSending} onClick={() => void makeCode()}>
                Connect a phone
              </Button>
            )}
          </div>
          <p className="text-sm">
            A connected phone can read your mail, set stars and check for new mail. It cannot change
            your accounts.
          </p>
          {connectedName !== null && (
            <p role="status" className="rounded border border-border p-3 text-sm">
              {`"${connectedName}" is connected.`}
            </p>
          )}
          {pairing && (
            <ConnectPhone
              key={pairing.code.code}
              pairing={pairing.code}
              onPoll={refreshNow}
              onNewCode={() => void makeCode()}
              onCancel={() => setPairing(null)}
            />
          )}
          {!data && loadError === null && (
            <p role="status" className="text-sm">
              Loading…
            </p>
          )}
          {data?.length === 0 && !pairing && (
            <p className="text-sm text-muted-foreground">There are no phones yet.</p>
          )}
          <ul aria-label="Phones" className="flex flex-col gap-3">
            {data?.map((device) => (
              <PhoneItem
                key={device.id}
                device={device}
                isSending={isSending}
                onBlock={() => void block(device.id)}
              />
            ))}
          </ul>
        </div>
      </main>
    </Shell>
  );
}
