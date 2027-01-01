import { useCallback, useEffect, useMemo, useState } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { createPhoneClient } from "./api/phone-client";
import { forgetConnection, readConnection, type Connection } from "./connection/connection";
import { phone } from "./phone";
import { ConnectScreen } from "./screens/ConnectScreen";
import { MainScreens } from "./screens/MainScreens";

type State =
  | { readonly status: "loading" }
  | { readonly status: "disconnected"; readonly wasBlocked: boolean }
  | { readonly status: "connected"; readonly connection: Connection };

export function App() {
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    const show = (connection: Connection | null) =>
      setState(
        connection
          ? { status: "connected", connection }
          : { status: "disconnected", wasBlocked: false },
      );
    readConnection(phone).then(show, () => show(null));
  }, []);

  /** Also removes all messages from the memory, because their page disappears. */
  const disconnect = useCallback(async (wasBlocked: boolean) => {
    setState({ status: "disconnected", wasBlocked });
    await forgetConnection(phone);
  }, []);

  return (
    <SafeAreaProvider>
      {state.status === "disconnected" && (
        <ConnectScreen
          wasBlocked={state.wasBlocked}
          onConnected={(connection) => setState({ status: "connected", connection })}
        />
      )}
      {state.status === "connected" && (
        <ConnectedApp
          key={state.connection.deviceId}
          connection={state.connection}
          onDisconnect={disconnect}
        />
      )}
    </SafeAreaProvider>
  );
}

function ConnectedApp({
  connection,
  onDisconnect,
}: {
  readonly connection: Connection;
  readonly onDisconnect: (wasBlocked: boolean) => Promise<void>;
}) {
  const api = useMemo(
    () => createPhoneClient({ connection, phone, onBlocked: () => void onDisconnect(true) }),
    [connection, onDisconnect],
  );
  return (
    <MainScreens
      api={api}
      serverName={new URL(connection.url).host}
      onDisconnect={async () => {
        // The phone also forgets the key when the server does not answer.
        await api.request("logout").catch(() => undefined);
        await onDisconnect(false);
      }}
    />
  );
}
