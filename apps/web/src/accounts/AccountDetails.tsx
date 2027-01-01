import type { Account } from "@inboxrove/api-types";
import { useId, useState } from "react";
import type { ApiClient } from "../api/client.js";
import { errorText } from "../api/error-text.js";
import { Button, ErrorNote } from "../components/controls.js";
import { formatDateTime } from "../format-time.js";
import { describeAccount, isCheckDue } from "./account-state.js";
import { openGoogleSignIn } from "./google-sign-in.js";
import { NewPasswordForm, type NewSignIn } from "./NewPasswordForm.js";
import { RenameForm } from "./RenameForm.js";
import { StateDot } from "./StateDot.js";

/** The properties of one account, and everything that the owner can do with it. */
export function AccountDetails({
  api,
  account,
  onChanged,
  onGoogle,
}: {
  readonly api: ApiClient;
  readonly account: Account;
  readonly onChanged: () => void;
  /** Runs before the browser leaves for the page of Google. */
  readonly onGoogle: () => void;
}) {
  const { id, label, generation, lifecycleState, coverage, lastSuccessAt, nextDueAt } = account;
  // Another user name can be another mailbox, so it stays when the account has mail.
  const editableUsername = lastSuccessAt === null ? account.username : null;
  const canChangeToGoogle =
    account.connectorKind === "imap" && account.capabilities.canUseGoogleSignIn;
  const { text, tone, help } = describeAccount(account);
  const [error, setError] = useState<unknown>(null);
  const [isSending, setIsSending] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [isChanging, setIsChanging] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const titleId = useId();
  const isChecking = isCheckDue(account);

  const run = async (send: () => Promise<unknown>) => {
    setIsSending(true);
    setError(null);
    try {
      await send();
      setIsAsking(false);
      setIsEditing(false);
      setIsChanging(false);
      setIsRenaming(false);
    } catch (err) {
      setError(err);
    } finally {
      setIsSending(false);
      // Also after an error, because the account can have a new state.
      onChanged();
    }
  };
  const signInWithGoogle = () => {
    onGoogle();
    return run(() => openGoogleSignIn(api, id));
  };
  const setPaused = (paused: boolean) =>
    run(() => api.request("updateAccount", { params: { id }, body: { generation, paused } }));

  const rename = (newLabel: string) =>
    run(() =>
      api.request("updateAccount", { params: { id }, body: { generation, label: newLabel } }),
    );
  const saveSignIn = (values: NewSignIn) =>
    run(() => api.request("reconnectAccount", { params: { id }, body: { generation, ...values } }));

  return (
    <section aria-labelledby={titleId} className="flex max-w-3xl flex-col gap-4">
      <h2 id={titleId} className="text-lg font-semibold wrap-anywhere">
        {label}
      </h2>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">State</dt>
        <dd>
          <span className="flex items-center gap-1.5">
            <StateDot tone={tone} />
            {text}
          </span>
        </dd>
        <dt className="text-muted-foreground">Connection</dt>
        <dd>
          {account.connectorKind === "gmail"
            ? "Gmail, with the Google sign-in"
            : "IMAP, with an app password"}
        </dd>
        {account.username !== null && (
          <>
            <dt className="text-muted-foreground">User name</dt>
            <dd className="wrap-anywhere">{account.username}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Last complete check</dt>
        <dd>{lastSuccessAt ? formatDateTime(lastSuccessAt) : "None yet"}</dd>
        <dt className="text-muted-foreground">Next check</dt>
        <dd>{isChecking ? "Now" : nextDueAt ? formatDateTime(nextDueAt) : "Not planned"}</dd>
        <dt className="text-muted-foreground">InboxRove shows</dt>
        <dd>
          {`Inbox, last ${coverage.days} days, up to ${coverage.maxMessages.toLocaleString("en")} messages`}
          {coverage.isTruncated && ". This Inbox has more. InboxRove shows only the newest ones."}
        </dd>
      </dl>
      {help && <p className="text-sm">{help}</p>}
      {error !== null && <ErrorNote>{errorText(error)}</ErrorNote>}
      {isAsking ? (
        <div className="flex flex-col gap-2 rounded border border-error p-3 text-sm">
          <p>
            InboxRove deletes the password and the message list of this account. The mailbox at the
            provider does not change.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={isSending}
              onClick={() => void run(() => api.request("disconnectAccount", { params: { id } }))}
            >
              Yes, disconnect
            </Button>
            <Button autoFocus disabled={isSending} onClick={() => setIsAsking(false)}>
              Keep the account
            </Button>
          </div>
        </div>
      ) : isChanging ? (
        <div className="flex flex-col gap-2 rounded border border-border p-3 text-sm">
          <p>
            Choose the same mail account at Google. After you agree, InboxRove deletes the app
            password and reads the Inbox again. The old message list stays until then, and no
            message counts as new after the change.
          </p>
          <p>If you do not finish the sign-in at Google, the account stays as it is.</p>
          <div className="flex flex-wrap gap-2">
            <Button isPrimary disabled={isSending} onClick={() => void signInWithGoogle()}>
              Continue to Google
            </Button>
            <Button disabled={isSending} onClick={() => setIsChanging(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : isEditing ? (
        <NewPasswordForm
          editableUsername={editableUsername}
          isSending={isSending}
          onSave={(values) => void saveSignIn(values)}
          onCancel={() => setIsEditing(false)}
        />
      ) : isRenaming ? (
        <RenameForm
          label={label}
          isSending={isSending}
          onSave={(newLabel) => void rename(newLabel)}
          onCancel={() => setIsRenaming(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {lifecycleState === "active" && (
            <>
              <Button
                disabled={isSending || isChecking}
                onClick={() => void run(() => api.request("refreshAccount", { params: { id } }))}
              >
                {isChecking ? "Checking…" : "Check now"}
              </Button>
              <Button disabled={isSending} onClick={() => void setPaused(true)}>
                Pause
              </Button>
            </>
          )}
          {lifecycleState === "paused" && (
            <Button disabled={isSending} onClick={() => void setPaused(false)}>
              Resume
            </Button>
          )}
          {account.connectorKind === "gmail" ? (
            <Button disabled={isSending} onClick={() => void signInWithGoogle()}>
              Sign in with Google
            </Button>
          ) : (
            <Button disabled={isSending} onClick={() => setIsEditing(true)}>
              {editableUsername === null ? "New password" : "Edit user name or password"}
            </Button>
          )}
          {canChangeToGoogle && (
            <Button disabled={isSending} onClick={() => setIsChanging(true)}>
              Change to Google sign-in
            </Button>
          )}
          <Button disabled={isSending} onClick={() => setIsRenaming(true)}>
            Rename
          </Button>
          <Button disabled={isSending} onClick={() => setIsAsking(true)}>
            Disconnect
          </Button>
        </div>
      )}
    </section>
  );
}
