import type { Db } from "mongodb";
import { COLLECTIONS } from "./schema.js";

interface OwnerSessionDoc {
  id_hash: string;
  owner_id: string;
  created_at: Date;
  expires_at: Date;
}

export interface OwnerSession {
  readonly ownerId: string;
  readonly expiresAt: Date;
}

const sessions = (db: Db) => db.collection<OwnerSessionDoc>(COLLECTIONS.ownerSession);

export async function createOwnerSession(
  db: Db,
  session: OwnerSession & { readonly idHash: string; readonly createdAt: Date },
): Promise<void> {
  await sessions(db).insertOne({
    id_hash: session.idHash,
    owner_id: session.ownerId,
    created_at: session.createdAt,
    expires_at: session.expiresAt,
  });
}

/**
 * Finds the owner of a session. This is the one read that cannot have an owner filter.
 * Checks the expiry time here, because MongoDB removes expired rows with a delay.
 */
export async function findOwnerSession(
  db: Db,
  idHash: string,
  now: Date,
): Promise<OwnerSession | null> {
  const doc = await sessions(db).findOne({ id_hash: idHash, expires_at: { $gt: now } });
  return doc ? { ownerId: doc.owner_id, expiresAt: doc.expires_at } : null;
}

export async function deleteOwnerSession(db: Db, ownerId: string, idHash: string): Promise<void> {
  await sessions(db).deleteOne({ owner_id: ownerId, id_hash: idHash });
}
