import { ApiRequestError, errorText } from "@inboxrove/client";
import { useState } from "react";
import { Platform, ScrollView, StyleSheet, Text } from "react-native";
import { Button, ErrorNote } from "../components/controls";
import { Screen } from "../components/Screen";
import { connect, readPairingCode, type Connection } from "../connection/connection";
import { phone } from "../phone";
import { useTheme } from "../theme";

const WRONG_CODE = 'This is not a code of InboxRove. Scan the code on the page "Phones".';
const NO_CODE =
  "No code was scanned. If the camera did not open, permit the camera for InboxRove in the Android settings.";
const OLD_CODE = "This code does not work any more. Make a new one on the web page.";

/** The model, so that the owner finds this phone in the list on the web page. */
function phoneName(): string {
  return Platform.OS === "android" ? Platform.constants.Model : "Phone";
}

export function ConnectScreen({
  wasBlocked,
  onConnected,
}: {
  readonly wasBlocked: boolean;
  readonly onConnected: (connection: Connection) => void;
}) {
  const theme = useTheme();
  const [problem, setProblem] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);

  const scan = async () => {
    setProblem(null);
    setIsConnecting(true);
    try {
      const text = await phone.scan();
      const code = text === null ? null : readPairingCode(text);
      if (code) onConnected(await connect(phone, code, phoneName()));
      else setProblem(text === null ? NO_CODE : WRONG_CODE);
    } catch (err) {
      const isOld = err instanceof ApiRequestError && err.code === "invalid_pairing_code";
      const isOffline = err instanceof TypeError;
      setProblem(
        isOld
          ? OLD_CODE
          : errorText(isOffline ? new ApiRequestError("network_error", null, true) : err),
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const text = [styles.text, { color: theme.text }];
  return (
    <Screen title="InboxRove">
      <ScrollView contentContainerStyle={styles.content}>
        {wasBlocked && (
          <ErrorNote text="This phone has no access any more. Connect it again to read your mail." />
        )}
        <Text role="heading" style={[styles.heading, { color: theme.text }]}>
          Connect this phone
        </Text>
        <Text style={text}>1. Open the InboxRove web page on your computer.</Text>
        <Text style={text}>{'2. Select "Phones", then "Connect a phone".'}</Text>
        <Text style={text}>3. Scan the code that the page shows.</Text>
        {problem !== null && <ErrorNote text={problem} />}
        <Button
          isPrimary
          label={isConnecting ? "Connecting…" : "Scan the code"}
          isDisabled={isConnecting}
          onPress={() => void scan()}
        />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14, maxWidth: 560 },
  heading: { fontSize: 22, fontWeight: "600" },
  text: { fontSize: 16, lineHeight: 24 },
});
