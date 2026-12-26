import type { Db } from "mongodb";
import type { MailAccountDoc } from "./mail.js";
import { COLLECTIONS } from "./schema.js";

const accounts = (db: Db) => db.collection<MailAccountDoc>(COLLECTIONS.mailAccount);

/** What the watchdog must know about an account. It has no data of the owner. */
export type WatchedAccount = Pick<
  MailAccountDoc,
  | "id"
  | "lifecycle_state"
  | "created_at"
  | "resumed_at"
  | "last_success_at"
  | "stopped_alert_at"
  | "is_stopped_alert_open"
>;

/** Finds the accounts of all owners, because one alert covers all of them. */
export function findWatchedAccounts(db: Db): Promise<WatchedAccount[]> {
  return accounts(db)
    .find({ lifecycle_state: { $ne: "deleting" } })
    .toArray();
}

/** Remembers that the owner got an alert for these accounts. */
export async function openStoppedAlert(db: Db, ids: readonly string[], now: Date): Promise<void> {
  await accounts(db).updateMany(
    { id: { $in: [...ids] } },
    { $set: { stopped_alert_at: now, is_stopped_alert_open: true } },
  );
}

/** The time of the alert stays, so that an account that often stops does not send many alerts. */
export async function closeStoppedAlert(db: Db, ids: readonly string[]): Promise<void> {
  await accounts(db).updateMany(
    { id: { $in: [...ids] } },
    { $set: { is_stopped_alert_open: false } },
  );
}
