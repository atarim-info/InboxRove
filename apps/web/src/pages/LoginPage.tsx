import { useState, type FormEvent } from "react";
import { errorText } from "../api/error-text.js";
import { Button, CenteredPage, ErrorNote } from "../components/controls.js";

export function LoginPage({ signIn }: { readonly signIn: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [isSending, setIsSending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSending(true);
    setError(null);
    try {
      await signIn(password);
    } catch (err) {
      setError(err);
      setPassword("");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <CenteredPage>
      <h1 className="text-lg font-semibold">InboxRove</h1>
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Password
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            autoFocus
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="rounded border border-border bg-background px-2.5 py-1.5"
          />
        </label>
        {error !== null && <ErrorNote>{errorText(error)}</ErrorNote>}
        <Button type="submit" isPrimary disabled={isSending}>
          Sign in
        </Button>
      </form>
    </CenteredPage>
  );
}
