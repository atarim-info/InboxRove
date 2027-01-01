import { useState, type FormEvent } from "react";
import { Button, TextField } from "../components/controls.js";

export interface NewSignIn {
  /** Without a password, the server keeps the stored one. */
  readonly password?: string;
  readonly username?: string;
}

/** Changes the password. Before the first complete check, it can also change the user name. */
export function NewPasswordForm({
  editableUsername,
  isSending,
  onSave,
  onCancel,
}: {
  /** The present user name. Null if the owner cannot change it. */
  readonly editableUsername: string | null;
  readonly isSending: boolean;
  readonly onSave: (values: NewSignIn) => void;
  readonly onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState(editableUsername ?? "");
  const canChangeUsername = editableUsername !== null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave({
      ...(password && { password }),
      ...(canChangeUsername && { username: username.trim() }),
    });
  };

  return (
    <form
      aria-label={canChangeUsername ? "User name or password" : "New password"}
      onSubmit={submit}
      className="flex flex-col gap-3 rounded border border-border p-3 text-sm"
    >
      <p>
        {canChangeUsername
          ? "Correct the user name, the password, or both. Use an app password from your mail provider, not your normal password."
          : "Make an app password at your mail provider, then enter it here. Do not use your normal password."}
      </p>
      {canChangeUsername && (
        <TextField
          label="Mail address or user name"
          name="username"
          autoComplete="off"
          required
          // The server refuses a name that has only spaces.
          pattern=".*\S.*"
          maxLength={320}
          value={username}
          onValue={setUsername}
        />
      )}
      <TextField
        label={
          canChangeUsername ? "New app password (empty: keep the old one)" : "New app password"
        }
        name="password"
        type="password"
        // The browser must not offer the InboxRove password here.
        autoComplete="new-password"
        required={!canChangeUsername}
        maxLength={1_024}
        value={password}
        onValue={setPassword}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPrimary disabled={isSending}>
          Save and connect
        </Button>
        <Button disabled={isSending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
