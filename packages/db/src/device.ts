import type { Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS, DEVICE_IDLE_DAYS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

/** A phone of the owner. The secret key never leaves the phone. */
export interface OwnerDeviceDoc extends OwnedDoc {
  readonly id: string;
  readonly name: string;
  /** P-256, as SPKI (the usual form of a public key) in base64url. */
  readonly public_key: string;
  readonly created_at: Date;
  readonly last_seen_at: Date;
}

interface DevicePairingDoc extends OwnedDoc {
  readonly code_hash: string;
  readonly expires_at: Date;
}

interface DeviceNonceDoc {
  readonly device_id: string;
  readonly nonce: string;
  readonly expires_at: Date;
}

const IDLE_MS = DEVICE_IDLE_DAYS * 24 * 60 * 60 * 1000;
/** One write for each request is not necessary. */
const TOUCH_MS = 60 * 60 * 1000;
const DUPLICATE_KEY = 11_000;

const devices = (db: Db, ownerId: string) =>
  ownerCollection<OwnerDeviceDoc>(db, COLLECTIONS.ownerDevice, ownerId);

// MongoDB removes expired rows with a delay, so each read checks the time too.
const notIdle = (now: Date) => ({ last_seen_at: { $gt: new Date(now.getTime() - IDLE_MS) } });

/** The time when the device ends, if it sends no other request. */
export const deviceExpiry = ({ last_seen_at }: OwnerDeviceDoc): Date =>
  new Date(last_seen_at.getTime() + IDLE_MS);

/** A new code replaces the old one. */
export async function savePairingCode(
  db: Db,
  ownerId: string,
  codeHash: string,
  expiresAt: Date,
): Promise<void> {
  await ownerCollection<DevicePairingDoc>(db, COLLECTIONS.devicePairing, ownerId).updateOne(
    {},
    { $set: { code_hash: codeHash, expires_at: expiresAt } },
    { upsert: true },
  );
}

/**
 * Uses the code and adds the device. Returns null for a wrong, used or expired code. This read
 * cannot have an owner filter, because the code tells who the owner is.
 */
export function pairDevice(
  { client, db }: Pick<DatabaseConnection, "client" | "db">,
  codeHash: string,
  device: { readonly id: string; readonly name: string; readonly publicKey: string },
  now: Date,
): Promise<OwnerDeviceDoc | null> {
  return withDbTransaction(client, async (session) => {
    const pairing = await db
      .collection<DevicePairingDoc>(COLLECTIONS.devicePairing)
      .findOneAndDelete({ code_hash: codeHash, expires_at: { $gt: now } }, { session });
    if (!pairing) return null;
    const doc = {
      id: device.id,
      name: device.name,
      public_key: device.publicKey,
      created_at: now,
      last_seen_at: now,
    };
    await devices(db, pairing.owner_id).insertOne(doc, { session });
    return { ...doc, owner_id: pairing.owner_id };
  });
}

/** Finds the device of a request. The caller must check the signature before it trusts the owner. */
export function findDevice(db: Db, deviceId: string, now: Date): Promise<OwnerDeviceDoc | null> {
  return db
    .collection<OwnerDeviceDoc>(COLLECTIONS.ownerDevice)
    .findOne({ id: deviceId, ...notIdle(now) });
}

/** Returns false if the device used this nonce before. Then somebody sent an old request again. */
export async function takeNonce(
  db: Db,
  deviceId: string,
  nonce: string,
  expiresAt: Date,
): Promise<boolean> {
  try {
    await db
      .collection<DeviceNonceDoc>(COLLECTIONS.deviceNonce)
      .insertOne({ device_id: deviceId, nonce, expires_at: expiresAt });
    return true;
  } catch (err) {
    if ((err as { code?: unknown }).code === DUPLICATE_KEY) return false;
    throw err;
  }
}

export async function touchDevice(db: Db, device: OwnerDeviceDoc, now: Date): Promise<void> {
  if (now.getTime() - device.last_seen_at.getTime() < TOUCH_MS) return;
  await devices(db, device.owner_id).updateOne({ id: device.id }, { $set: { last_seen_at: now } });
}

export function listDevices(db: Db, ownerId: string, now: Date): Promise<OwnerDeviceDoc[]> {
  return devices(db, ownerId).find(notIdle(now)).sort({ created_at: -1, id: 1 }).toArray();
}

/** Returns false if the owner has no such device. Its next request gets a 401. */
export async function deleteDevice(db: Db, ownerId: string, deviceId: string): Promise<boolean> {
  const { deletedCount } = await devices(db, ownerId).deleteMany({ id: deviceId });
  return deletedCount > 0;
}
