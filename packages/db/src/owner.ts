import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { COLLECTIONS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

// The built-in login has one owner. An identity provider can add its own issuer later.
const LOCAL_OWNER = { issuer: "local", subject: "owner" } as const;

interface OwnerDoc {
  id: string;
  issuer: string;
  subject: string;
  password_hash?: string;
  created_at: Date;
}

export interface LocalOwner {
  readonly ownerId: string;
  readonly passwordHash: string;
}

export async function findLocalOwner(db: Db): Promise<LocalOwner | null> {
  const doc = await db.collection<OwnerDoc>(COLLECTIONS.owner).findOne(LOCAL_OWNER);
  return doc?.password_hash ? { ownerId: doc.id, passwordHash: doc.password_hash } : null;
}

/** Creates the owner, or changes the password and ends all sessions of the owner. */
export async function provisionLocalOwner(
  { client, db }: Pick<DatabaseConnection, "client" | "db">,
  passwordHash: string,
): Promise<{ readonly ownerId: string; readonly created: boolean }> {
  const newId = randomUUID();
  const ownerId = await withDbTransaction(client, async (session) => {
    const doc = await db.collection<OwnerDoc>(COLLECTIONS.owner).findOneAndUpdate(
      LOCAL_OWNER,
      {
        $set: { password_hash: passwordHash },
        $setOnInsert: { id: newId, created_at: new Date() },
      },
      { upsert: true, returnDocument: "after", session },
    );
    if (!doc) {
      throw new Error("The owner was not saved");
    }
    // A new password also ends the access of each phone.
    for (const name of [
      COLLECTIONS.ownerSession,
      COLLECTIONS.ownerDevice,
      COLLECTIONS.devicePairing,
    ]) {
      await db.collection(name).deleteMany({ owner_id: doc.id }, { session });
    }
    return doc.id;
  });
  return { ownerId, created: ownerId === newId };
}
