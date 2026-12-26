import type { Db } from "mongodb";
import { COLLECTIONS } from "./schema.js";

interface HeartbeatDoc {
  readonly _id: "worker";
  readonly beat_at: Date;
}

const heartbeats = (db: Db) => db.collection<HeartbeatDoc>(COLLECTIONS.workerHeartbeat);

/** The worker calls this at regular times. The API can then see that the worker is active. */
export async function recordHeartbeat(db: Db, now: Date): Promise<void> {
  await heartbeats(db).updateOne({ _id: "worker" }, { $set: { beat_at: now } }, { upsert: true });
}

/** Returns null if no worker ever ran with this database. */
export async function readHeartbeat(db: Db): Promise<Date | null> {
  return (await heartbeats(db).findOne({ _id: "worker" }))?.beat_at ?? null;
}
