import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Device } from "@inboxrove/api-types";
import {
  deleteDevice,
  deviceExpiry,
  listDevices,
  pairDevice,
  savePairingCode,
  type OwnerDeviceDoc,
} from "@inboxrove/db";
import type { FastifyInstance } from "fastify";
import { ID_PARAMS, ownerIdOf } from "./accounts.js";
import type { AppOptions } from "./app.js";
import { readPublicKey } from "./auth/device.js";
import { ApiError } from "./errors.js";

type DeviceOptions = Pick<AppOptions, "connection" | "sessionSecret" | "logger" | "phoneUrl"> & {
  readonly now: () => Date;
};

const CODE_TTL_MS = 5 * 60 * 1000;
const ATTEMPTS_PER_MINUTE = 10;

const toDevice = (doc: OwnerDeviceDoc): Device => ({
  id: doc.id,
  name: doc.name,
  createdAt: doc.created_at.toISOString(),
  lastSeenAt: doc.last_seen_at.toISOString(),
  expiresAt: deviceExpiry(doc).toISOString(),
});

/** Connects phones. Only a browser with a session can make a code, or see and delete a phone. */
export function registerDevices(app: FastifyInstance, options: DeviceOptions): void {
  const { connection, sessionSecret, logger, phoneUrl, now } = options;
  const { db } = connection;
  const hashCode = (code: string): string =>
    createHmac("sha256", sessionSecret).update(`pairing:${code}`).digest("base64url");

  app.post("/api/auth/pairing-codes", async (request, reply) => {
    if (!phoneUrl) throw new ApiError("phone_not_configured");
    const code = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now().getTime() + CODE_TTL_MS);
    await savePairingCode(db, ownerIdOf(request), hashCode(code), expiresAt);
    logger.info({ requestId: request.id }, "Pairing code made");
    return reply.code(201).send({ url: phoneUrl, code, expiresAt: expiresAt.toISOString() });
  });

  app.post<{ Body: { code: string; name: string; publicKey: string } }>(
    "/api/auth/devices",
    {
      config: { rateLimit: { max: ATTEMPTS_PER_MINUTE, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["code", "name", "publicKey"],
          properties: {
            code: { type: "string", minLength: 1, maxLength: 100 },
            name: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
            publicKey: { type: "string", minLength: 1, maxLength: 200 },
          },
        },
      },
    },
    async (request, reply) => {
      const { code, name, publicKey } = request.body;
      if (!readPublicKey(publicKey)) throw new ApiError("invalid_request");
      const device = { id: randomUUID(), name: name.trim(), publicKey };
      const added = await pairDevice(connection, hashCode(code), device, now());
      if (!added) {
        logger.warn({ requestId: request.id }, "Device refused: wrong or old pairing code");
        throw new ApiError("invalid_pairing_code");
      }
      logger.info({ requestId: request.id, deviceId: added.id }, "Device connected");
      return reply.code(201).send(toDevice(added));
    },
  );

  app.get("/api/auth/devices", async (request) => {
    const devices = await listDevices(db, ownerIdOf(request), now());
    return { devices: devices.map(toDevice) };
  });

  app.delete<{ Params: { id: string } }>(
    "/api/auth/devices/:id",
    { schema: { params: ID_PARAMS } },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await deleteDevice(db, ownerIdOf(request), id))) throw new ApiError("not_found");
      logger.info({ requestId: request.id, deviceId: id }, "Device deleted");
      return reply.code(204).send();
    },
  );
}
