import {
  MongoError,
  MongoNetworkError,
  MongoNotConnectedError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
} from "mongodb";

/** True if the database cannot be reached now, so that the same request can work later. */
export function isDatabaseUnavailable(err: unknown): boolean {
  return (
    err instanceof MongoNetworkError ||
    err instanceof MongoServerSelectionError ||
    err instanceof MongoNotConnectedError ||
    err instanceof MongoTopologyClosedError ||
    // The server adds this label, for example while it changes the primary node.
    (err instanceof MongoError && err.hasErrorLabel("RetryableWriteError"))
  );
}
