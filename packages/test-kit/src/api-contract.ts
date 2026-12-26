import { readFileSync } from "node:fs";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";

interface MediaType {
  readonly schema: object;
  readonly example: unknown;
}

interface SpecResponse {
  readonly $ref?: string;
  readonly content?: { readonly "application/json"?: MediaType; readonly "text/plain"?: MediaType };
}

interface SpecOperation {
  readonly operationId: string;
  readonly "x-planned"?: boolean;
  readonly security?: readonly object[];
  readonly requestBody?: { readonly content: { readonly "application/json": MediaType } };
  readonly responses: Readonly<Record<string, SpecResponse>>;
}

export interface ApiOperation {
  readonly id: string;
  readonly method: string;
  /** The path in the OpenAPI form, for example `/api/accounts/{id}`. */
  readonly path: string;
  /** True when the server does not have this route yet. */
  readonly isPlanned: boolean;
  readonly isPublic: boolean;
  readonly successStatus: number;
  readonly requestExample: unknown;
  readonly responseExample: unknown;
  /** Returns the problems of a request body. An empty list means that it is correct. */
  checkRequest(body: unknown): string[];
  /** Returns the problems of a response. An empty list means that it is correct. */
  checkResponse(status: number, body: unknown): string[];
}

// src/ and dist/ have the same depth, so this address is correct in both.
const SPEC_FILE = new URL("../../../docs/api/openapi.yaml", import.meta.url);

/** Reads docs/api/openapi.yaml. Tests and the mock server use it. */
export function loadApiOperations(): ApiOperation[] {
  const spec = parse(readFileSync(SPEC_FILE, "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
    components: { responses: Record<string, SpecResponse> };
  };
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats.default(ajv);
  // The schemas refer to each other with "#/components/...", so each one needs that root.
  const compile = (media: MediaType) =>
    ajv.compile({ ...media.schema, components: spec.components });
  const problems = (validate: ValidateFunction | undefined, body: unknown): string[] => {
    // An empty body is correct only without a schema, and the opposite.
    if (!validate) return body === undefined ? [] : ["the body must be empty"];
    if (validate(body)) return [];
    return (validate.errors ?? []).map((e) => `${e.instancePath || "body"} ${e.message ?? ""}`);
  };

  return Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => method !== "parameters")
      .map(([method, value]): ApiOperation => {
        const operation = value as SpecOperation;
        const responses = new Map(
          Object.entries(operation.responses).map(([status, response]) => {
            const name = response.$ref?.split("/").at(-1);
            const content = (name ? spec.components.responses[name] : response)?.content;
            const media = content?.["application/json"] ?? content?.["text/plain"];
            return [status, { media, validate: media && compile(media) }];
          }),
        );
        const success = [...responses].find(([status]) => status.startsWith("2"));
        const requestMedia = operation.requestBody?.content["application/json"];
        const validateRequest = requestMedia && compile(requestMedia);
        return {
          id: operation.operationId,
          method: method.toUpperCase(),
          path,
          isPlanned: operation["x-planned"] === true,
          isPublic: operation.security?.length === 0,
          successStatus: Number(success?.[0]),
          requestExample: requestMedia?.example,
          responseExample: success?.[1].media?.example,
          checkRequest: (body) => problems(validateRequest, body),
          checkResponse: (status, body) => {
            const known = responses.get(String(status));
            if (!known && status < 400) return [`the status ${status} is not in the description`];
            return problems((known ?? responses.get("default"))?.validate, body);
          },
        };
      }),
  );
}
