import { useState, type FormEvent } from "react";
import { Button, TextField } from "../components/controls.js";

export function RenameForm({
  label,
  isSending,
  onSave,
  onCancel,
}: {
  readonly label: string;
  readonly isSending: boolean;
  readonly onSave: (label: string) => void;
  readonly onCancel: () => void;
}) {
  const [value, setValue] = useState(label);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) onSave(value.trim());
  };

  return (
    <form
      aria-label="Rename"
      onSubmit={submit}
      className="flex flex-col gap-3 rounded border border-border p-3 text-sm"
    >
      <p>This name is only for you. It changes nothing at the mail provider.</p>
      <TextField
        label="Name in InboxRove"
        name="label"
        autoComplete="off"
        required
        maxLength={100}
        value={value}
        onValue={setValue}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPrimary disabled={isSending}>
          Save
        </Button>
        <Button disabled={isSending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
