import { OPERATIONS } from "@inboxrove/api-types";
import {
  ApiRequestError,
  buildPath,
  readAnswer,
  type AnyInput,
  type ApiClient,
  type OperationName,
} from "@inboxrove/client";
import { DEVICE_HEADERS, deviceSigningText } from "@inboxrove/core/device";
import type { Connection } from "../connection/connection";
import type { Phone } from "../phone";

/** The server permits 2 minutes. A smaller difference is not the cause of a refusal. */
const CLOCK_TOLERANCE_MS = 60_000;

export interface PhoneClientOptions {
  readonly connection: Connection;
  readonly phone: Pick<Phone, "sign" | "sha256" | "randomText">;
  /** Called when the server does not know this phone any more. */
  readonly onBlocked: () => void;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/** Calls the API through the BFF. The phone signs each request with its own key. */
export function createPhoneClient({
  connection: { url, deviceId },
  phone,
  onBlocked,
  fetch: fetchFunction = fetch,
  now = Date.now,
}: PhoneClientOptions): ApiClient {
  /** The time of the server minus the time of the phone. */
  let clockDifference = 0;

  const send = async (name: OperationName, input: AnyInput): Promise<Response> => {
    const { method, path } = OPERATIONS[name];
    const target = buildPath(path, input);
    const body = input.body === undefined ? "" : JSON.stringify(input.body);
    const signed = {
      deviceId,
      time: String(now() + clockDifference),
      nonce: await phone.randomText(),
      bodyHash: await phone.sha256(body),
    };
    const signature = await phone.sign(deviceSigningText({ method, url: target, ...signed }));
    try {
      return await fetchFunction(url + target, {
        method,
        headers: {
          accept: "application/json",
          [DEVICE_HEADERS.id]: signed.deviceId,
          [DEVICE_HEADERS.time]: signed.time,
          [DEVICE_HEADERS.nonce]: signed.nonce,
          [DEVICE_HEADERS.bodyHash]: signed.bodyHash,
          [DEVICE_HEADERS.signature]: signature,
          ...(body && { "content-type": "application/json" }),
        },
        ...(body && { body }),
        ...(input.signal ? { signal: input.signal } : {}),
      });
    } catch (err) {
      if (input.signal?.aborted) throw err;
      throw new ApiRequestError("network_error", null, true);
    }
  };

  /** Returns true when the clock of the phone was wrong, so that a second attempt can work. */
  const correctClock = (response: Response): boolean => {
    const serverTime = Date.parse(response.headers.get("date") ?? "");
    const error = serverTime - (now() + clockDifference);
    if (Number.isNaN(error) || Math.abs(error) < CLOCK_TOLERANCE_MS) return false;
    clockDifference += error;
    return true;
  };

  const request = async (name: OperationName, input: AnyInput = {}): Promise<unknown> => {
    let response = await send(name, input);
    if (response.status === 401 && correctClock(response)) response = await send(name, input);
    try {
      return await readAnswer(response);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "unauthenticated") onBlocked();
      throw err;
    }
  };

  return { request: request as ApiClient["request"] };
}
