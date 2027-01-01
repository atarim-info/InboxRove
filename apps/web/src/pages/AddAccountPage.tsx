import { PROVIDER_PRESETS } from "@inboxrove/connector-imap/presets";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { openGoogleSignIn } from "../accounts/google-sign-in.js";
import { saveSelectedAccount } from "../accounts/selected-account.js";
import type { ApiClient } from "../api/client.js";
import { errorText } from "../api/error-text.js";
import { Button, ErrorNote, TextField } from "../components/controls.js";
import { Shell } from "../components/Shell.js";

const OTHER = "other";
const GOOGLE = "google";
const DEFAULT_PORT = "993";

export function AddAccountPage({
  api,
  signOut,
}: {
  readonly api: ApiClient;
  readonly signOut: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [providerId, setProviderId] = useState<string>(PROVIDER_PRESETS[0]?.id ?? OTHER);
  const [host, setHost] = useState("");
  const [port, setPort] = useState(DEFAULT_PORT);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [isSending, setIsSending] = useState(false);
  const preset = PROVIDER_PRESETS.find(({ id }) => id === providerId);

  const isGoogle = providerId === GOOGLE;

  const addGoogleAccount = async () => {
    const body = { connectorKind: "gmail", label: label.trim() } as const;
    const { id } = await api.request("createAccount", { body });
    saveSelectedAccount(id);
    try {
      await openGoogleSignIn(api, id);
    } catch {
      // The account exists now, and its page has a button for the next attempt.
      await navigate("/accounts?signin=failed");
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSending(true);
    setError(null);
    try {
      if (isGoogle) {
        await addGoogleAccount();
        return;
      }
      const { id } = await api.request("createAccount", {
        body: {
          connectorKind: "imap",
          // A label has at most 100 characters.
          label: (label.trim() || username).slice(0, 100),
          host: preset?.host ?? host.trim(),
          port: preset?.port ?? Number(port),
          username: username.trim(),
          password,
        },
      });
      saveSelectedAccount(id);
      await navigate("/accounts");
    } catch (err) {
      setError(err);
      setIsSending(false);
    }
  };

  return (
    <Shell title="Add an account" signOut={signOut} error={null}>
      <main className="mx-auto w-full max-w-xl flex-1 overflow-y-auto p-4">
        <h1 className="mb-4 text-lg font-semibold">Add an account</h1>
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-sm">
            Provider
            <select
              value={providerId}
              onChange={(event) => setProviderId(event.target.value)}
              className="rounded border border-field bg-background px-2.5 py-1.5"
            >
              {PROVIDER_PRESETS.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              <option value={GOOGLE}>Gmail: sign in with Google</option>
              <option value={OTHER}>Other mail server</option>
            </select>
          </label>
          {preset ? (
            <section
              aria-label="How to get it"
              className="flex flex-col gap-2 rounded border border-border bg-card p-3 text-sm"
            >
              <p>
                InboxRove needs an app password. It is a long random password that works for one app
                only. Do not use your normal password.
              </p>
              <ol className="list-decimal pl-5">
                {preset.appPasswordSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {preset.quirks.length > 0 && (
                <details>
                  <summary className="cursor-pointer">Good to know</summary>
                  <ul className="list-disc pt-1 pl-5">
                    {preset.quirks.map((quirk) => (
                      <li key={quirk}>{quirk}</li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          ) : isGoogle ? (
            <p className="rounded border border-border bg-card p-3 text-sm">
              Google asks you to sign in and to permit InboxRove to see the headers of your mail.
              InboxRove does not see your Google password. This also works for a Google Workspace
              account, if its administrator permits it.
            </p>
          ) : (
            <>
              <TextField
                label="IMAP server"
                name="host"
                required
                maxLength={253}
                value={host}
                onValue={setHost}
              />
              <TextField
                label="Port"
                name="port"
                type="number"
                min={1}
                max={65_535}
                required
                value={port}
                onValue={setPort}
              />
            </>
          )}
          {!isGoogle && (
            <>
              <TextField
                label="Mail address or user name"
                name="username"
                autoComplete="off"
                required
                maxLength={320}
                value={username}
                onValue={setUsername}
              />
              <TextField
                label="App password"
                name="password"
                type="password"
                // The browser must not offer the InboxRove password here.
                autoComplete="new-password"
                required
                maxLength={1_024}
                value={password}
                onValue={setPassword}
              />
            </>
          )}
          <TextField
            label={isGoogle ? "Name in InboxRove" : "Name in InboxRove (optional)"}
            name="label"
            required={isGoogle}
            autoComplete="off"
            maxLength={100}
            value={label}
            onValue={setLabel}
          />
          <p className="text-sm text-muted-foreground">
            InboxRove only reads this mailbox. It never sends, deletes or changes a message.
          </p>
          {error !== null && <ErrorNote>{errorText(error)}</ErrorNote>}
          <div className="flex items-center gap-3">
            <Button type="submit" isPrimary disabled={isSending}>
              {isGoogle ? "Continue to Google" : "Add the account"}
            </Button>
            <Link to="/accounts" className="text-sm text-primary underline">
              Cancel
            </Link>
          </div>
        </form>
      </main>
    </Shell>
  );
}
