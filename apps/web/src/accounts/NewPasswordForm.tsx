import { useState, type FormEvent } from "react";
import { Button, TextField } from "../components/controls.js";

export interface NewPassword {
  readonly password: string;
  readonly username?: string;
}

export function NewPasswordForm({
  canChangeUsername,
  isSending,
  onSave,
  onCancel,
}: {
  readonly canChangeUsername: boolean;
  readonly isSending: boolean;
  readonly onSave: (values: NewPassword) => void;
  readonly onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = username.trim();
    onSave({ password, ...(name && { username: name }) });
  };

  return (
    <form
      aria-label="New password"
      onSubmit={submit}
      className="flex flex-col gap-3 rounded border border-border p-3 text-sm"
    >
      <p>
        Make an app password at your mail provider, then enter it here. Do not use your normal
        password.
      </p>
      {canChangeUsername && (
        <TextField
          label="Mail address or user name (leave it empty if it is correct)"
          name="username"
          autoComplete="off"
          maxLength={320}
          value={username}
          onValue={setUsername}
        />
      )}
      <TextField
        label="New app password"
        name="password"
        type="password"
        // The browser must not offer the InboxRove password here.
        autoComplete="new-password"
        required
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
