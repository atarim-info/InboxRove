import { MetricsRegistry } from "@inboxrove/core";
import { readHeartbeat, requestRefresh } from "@inboxrove/db";
import type { FastifyInstance } from "fastify";
import { ID_PARAMS, ownerIdOf } from "./accounts.js";
import type { AppOptions } from "./app.js";
import { ApiError } from "./errors.js";

/** The worker writes a heartbeat every 15 seconds, so this permits some late ones. */
const MAX_HEARTBEAT_AGE_MS = 60_000;

/** Adds the refresh route, and the routes that tell how the service works. */
export function registerOperations(
  app: FastifyInstance,
  { connection: { db }, now }: Pick<AppOptions, "connection"> & { readonly now: () => Date },
): void {
  app.get("/healthz", async () => ({ status: "ok" }));

  app.get("/readyz", async () => {
    // Without a database, this throws, and the client gets a 503 too.
    const beatAt = await readHeartbeat(db);
    if (!beatAt || now().getTime() - beatAt.getTime() > MAX_HEARTBEAT_AGE_MS) {
      throw new ApiError("worker_inactive");
    }
    return { status: "ok" };
  });

  app.get("/metrics", async (_request, reply) => {
    const metrics = new MetricsRegistry();
    const beatAt = await readHeartbeat(db);
    metrics.setGauge(
      "inboxrove_worker_heartbeat_timestamp_seconds",
      beatAt ? beatAt.getTime() / 1_000 : 0,
      { role: "worker" },
    );
    return reply.type("text/plain; charset=utf-8").send(metrics.renderPrometheus());
  });

  app.post<{ Params: { id: string } }>(
    "/api/accounts/:id/refresh",
    { schema: { params: ID_PARAMS } },
    async (request, reply) => {
      const status = await requestRefresh(db, ownerIdOf(request), request.params.id, now());
      if (status === "not_found") throw new ApiError("not_found");
      // The client did not know that the account is paused, or that its password is refused.
      if (status === "not_active") throw new ApiError("stale_generation");
      return reply.code(202).send({ status });
    },
  );
}
