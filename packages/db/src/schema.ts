import type { IndexDescription } from "mongodb";

export const CURRENT_SCHEMA_VERSION = 18;

/** A phone that sends no request for so long must connect again. */
export const DEVICE_IDLE_DAYS = 90;

export const COLLECTIONS = {
  owner: "owner",
  ownerSession: "owner_session",
  ownerDevice: "owner_device",
  devicePairing: "device_pairing",
  deviceNonce: "device_nonce",
  mailAccount: "mail_account",
  mailCredential: "mail_credential",
  mailMessage: "mail_message",
  messageIdentity: "message_identity",
  messageText: "message_text",
  syncCheckpoint: "sync_checkpoint",
  syncStage: "sync_stage",
  deletionLedger: "deletion_ledger",
  systemMeta: "system_meta",
  workerHeartbeat: "worker_heartbeat",
} as const;

export interface CollectionSchemaSpec {
  readonly name: string;
  readonly validator: Record<string, unknown>;
  readonly indexes: readonly IndexDescription[];
  /** Names of old indexes. The migration deletes them before it makes the new ones. */
  readonly oldIndexes?: readonly string[];
}

export const COLLECTION_SPECS: readonly CollectionSchemaSpec[] = [
  {
    name: COLLECTIONS.owner,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["id", "issuer", "subject", "created_at"],
        properties: {
          id: { bsonType: "string" },
          issuer: { bsonType: "string" },
          subject: { bsonType: "string" },
          password_hash: { bsonType: "string" },
          created_at: { bsonType: "date" },
        },
      },
    },
    indexes: [
      { key: { id: 1 }, name: "uid_owner_id", unique: true },
      { key: { issuer: 1, subject: 1 }, name: "uid_owner_identity", unique: true },
    ],
  },
  {
    name: COLLECTIONS.ownerSession,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["id_hash", "owner_id", "created_at", "expires_at"],
        properties: {
          id_hash: { bsonType: "string" },
          owner_id: { bsonType: "string" },
          created_at: { bsonType: "date" },
          expires_at: { bsonType: "date" },
        },
      },
    },
    indexes: [
      { key: { id_hash: 1 }, name: "uid_session_hash", unique: true },
      { key: { owner_id: 1 }, name: "idx_session_owner" },
      { key: { expires_at: 1 }, name: "ttl_session_expiry", expireAfterSeconds: 0 },
    ],
  },
  {
    name: COLLECTIONS.ownerDevice,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["id", "owner_id", "name", "public_key", "created_at", "last_seen_at"],
        properties: {
          id: { bsonType: "string" },
          owner_id: { bsonType: "string" },
          name: { bsonType: "string" },
          public_key: { bsonType: "string" },
          created_at: { bsonType: "date" },
          last_seen_at: { bsonType: "date" },
        },
      },
    },
    indexes: [
      { key: { id: 1 }, name: "uid_device_id", unique: true },
      { key: { owner_id: 1, created_at: -1 }, name: "idx_device_owner" },
      {
        key: { last_seen_at: 1 },
        name: "ttl_device_idle",
        expireAfterSeconds: DEVICE_IDLE_DAYS * 24 * 60 * 60,
      },
    ],
  },
  {
    // The code that connects a new phone. The owner has one at most.
    name: COLLECTIONS.devicePairing,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["owner_id", "code_hash", "expires_at"],
        properties: {
          owner_id: { bsonType: "string" },
          code_hash: { bsonType: "string" },
          expires_at: { bsonType: "date" },
        },
      },
    },
    indexes: [
      { key: { owner_id: 1 }, name: "uid_pairing_owner", unique: true },
      { key: { code_hash: 1 }, name: "uid_pairing_code", unique: true },
      { key: { expires_at: 1 }, name: "ttl_pairing_expiry", expireAfterSeconds: 0 },
    ],
  },
  {
    // The requests of the last minutes, so that nobody can send one of them again.
    name: COLLECTIONS.deviceNonce,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["device_id", "nonce", "expires_at"],
        properties: {
          device_id: { bsonType: "string" },
          nonce: { bsonType: "string" },
          expires_at: { bsonType: "date" },
        },
      },
    },
    indexes: [
      { key: { device_id: 1, nonce: 1 }, name: "uid_device_nonce", unique: true },
      { key: { expires_at: 1 }, name: "ttl_device_nonce", expireAfterSeconds: 0 },
    ],
  },
  {
    name: COLLECTIONS.mailAccount,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: [
          "id",
          "owner_id",
          "connector_kind",
          "label",
          "lifecycle_state",
          "generation",
          "fence_revision",
          "sync_sequence",
          "ack_sequence",
        ],
        properties: {
          id: { bsonType: "string" },
          owner_id: { bsonType: "string" },
          connector_kind: { enum: ["imap", "gmail"] },
          imap_config: {
            bsonType: "object",
            required: ["host", "port", "username"],
            // No other field is possible, so nobody can store a password here by mistake.
            additionalProperties: false,
            properties: {
              host: { bsonType: "string" },
              port: { bsonType: "int" },
              username: { bsonType: "string" },
            },
          },
          created_at: { bsonType: "date" },
          resumed_at: { bsonType: "date" },
          stopped_alert_at: { bsonType: "date" },
          is_stopped_alert_open: { bsonType: "bool" },
          label: { bsonType: "string" },
          lifecycle_state: {
            enum: ["active", "paused", "reauthorization_required", "deleting"],
          },
          generation: { bsonType: "int" },
          fence_revision: { bsonType: "int" },
          sync_sequence: { bsonType: "long" },
          ack_sequence: { bsonType: "long" },
          alerted_sequence: { bsonType: "long" },
          next_due_at: { bsonType: ["date", "null"] },
          last_success_at: { bsonType: ["date", "null"] },
          is_truncated: { bsonType: "bool" },
          health_code: { bsonType: ["string", "null"] },
          failure_count: { bsonType: "int" },
          lease_id: { bsonType: ["string", "null"] },
          lease_expires_at: { bsonType: ["date", "null"] },
        },
      },
    },
    indexes: [
      { key: { id: 1 }, name: "uid_account_id", unique: true },
      {
        key: { owner_id: 1, lifecycle_state: 1, next_due_at: 1 },
        name: "idx_account_schedule",
      },
      // The worker looks for due accounts of all owners.
      { key: { lifecycle_state: 1, next_due_at: 1 }, name: "idx_account_due" },
    ],
  },
  {
    name: COLLECTIONS.mailCredential,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["owner_id", "account_id", "key_version", "nonce", "ciphertext", "updated_at"],
        // No other field is possible, so nobody can store a plain password here by mistake.
        additionalProperties: false,
        properties: {
          _id: {},
          owner_id: { bsonType: "string" },
          account_id: { bsonType: "string" },
          key_version: { bsonType: "int" },
          nonce: { bsonType: "string" },
          ciphertext: { bsonType: "string" },
          updated_at: { bsonType: "date" },
        },
      },
    },
    indexes: [{ key: { account_id: 1 }, name: "uid_credential_account", unique: true }],
  },
  {
    name: COLLECTIONS.mailMessage,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: [
          "id",
          "owner_id",
          "account_id",
          "source_epoch",
          "source_key",
          "received_at",
          "first_observed_at",
          "from",
          "to",
          "subject",
          "unread",
          "first_seen_sequence",
        ],
        properties: {
          id: { bsonType: "string" },
          owner_id: { bsonType: "string" },
          account_id: { bsonType: "string" },
          source_epoch: { bsonType: "string" },
          source_key: { bsonType: "string" },
          received_at: { bsonType: "date" },
          first_observed_at: { bsonType: "date" },
          from: { bsonType: "string" },
          to: { bsonType: "string" },
          subject: { bsonType: "string" },
          snippet: { bsonType: "string" },
          date_is_fallback: { bsonType: "bool" },
          message_id: { bsonType: "string" },
          external_url: { bsonType: "string" },
          unread: { bsonType: "bool" },
          is_important: { bsonType: "bool" },
          first_seen_sequence: { bsonType: "long" },
        },
      },
    },
    indexes: [
      { key: { id: 1 }, name: "uid_message_id", unique: true },
      {
        key: { account_id: 1, source_epoch: 1, source_key: 1 },
        name: "uid_message_source",
        unique: true,
      },
      {
        key: { owner_id: 1, received_at: -1, id: -1 },
        name: "idx_message_list",
      },
      {
        key: { owner_id: 1, account_id: 1, received_at: -1, id: -1 },
        name: "idx_message_account_list",
      },
      {
        key: { owner_id: 1, account_id: 1, first_seen_sequence: 1 },
        name: "idx_message_new_count",
      },
      {
        key: { owner_id: 1, account_id: 1, unread: 1 },
        name: "idx_message_unread_count",
      },
      {
        key: { owner_id: 1, is_important: 1, received_at: -1, id: -1 },
        name: "idx_message_important",
        // Few messages are important, so the index is small.
        partialFilterExpression: { is_important: true },
      },
      {
        key: { owner_id: 1, from: "text", to: "text", subject: "text" },
        name: "idx_message_owner_search",
        // The language of a message is not known. With a language, MongoDB ignores words such
        // as "the".
        default_language: "none",
      },
    ],
    oldIndexes: ["idx_message_search"],
  },
  {
    name: COLLECTIONS.messageIdentity,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: [
          "owner_id",
          "account_id",
          "source_epoch",
          "source_key",
          "first_observed_at",
          "first_seen_sequence",
        ],
        additionalProperties: false,
        properties: {
          _id: {},
          owner_id: { bsonType: "string" },
          account_id: { bsonType: "string" },
          source_epoch: { bsonType: "string" },
          source_key: { bsonType: "string" },
          first_observed_at: { bsonType: "date" },
          first_seen_sequence: { bsonType: "long" },
          received_at: { bsonType: "date" },
          is_baseline: { bsonType: "bool" },
          problem_code: { bsonType: "string" },
        },
      },
    },
    indexes: [
      {
        key: { account_id: 1, source_epoch: 1, source_key: 1 },
        name: "uid_identity_source",
        unique: true,
      },
      { key: { owner_id: 1, account_id: 1 }, name: "idx_identity_owner_account" },
    ],
  },
  {
    name: COLLECTIONS.messageText,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: [
          "owner_id",
          "account_id",
          "message_id",
          "status",
          "requested_at",
          // Without this field, MongoDB never deletes the text.
          "expires_at",
        ],
        additionalProperties: false,
        properties: {
          _id: {},
          owner_id: { bsonType: "string" },
          account_id: { bsonType: "string" },
          message_id: { bsonType: "string" },
          status: { enum: ["waiting", "reading", "ready", "failed"] },
          requested_at: { bsonType: "date" },
          claimed_at: { bsonType: "date" },
          expires_at: { bsonType: "date" },
          text: { bsonType: "string" },
          is_cut: { bsonType: "bool" },
          links: {
            bsonType: "array",
            items: {
              bsonType: "object",
              required: ["start", "end", "url"],
              additionalProperties: false,
              properties: {
                start: { bsonType: "int" },
                end: { bsonType: "int" },
                url: { bsonType: "string" },
              },
            },
          },
          problem: { bsonType: "string" },
        },
      },
    },
    indexes: [
      { key: { message_id: 1 }, name: "uid_text_message", unique: true },
      { key: { owner_id: 1, account_id: 1 }, name: "idx_text_owner_account" },
      { key: { status: 1, requested_at: 1 }, name: "idx_text_queue" },
      { key: { expires_at: 1 }, name: "ttl_text_expiry", expireAfterSeconds: 0 },
    ],
  },
  {
    name: COLLECTIONS.syncCheckpoint,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["owner_id", "account_id", "generation", "mode", "source_epoch"],
        properties: {
          owner_id: { bsonType: "string" },
          account_id: { bsonType: "string" },
          generation: { bsonType: "int" },
          mode: { enum: ["baseline", "incremental"] },
          source_epoch: { bsonType: "string" },
          cursor: { bsonType: ["string", "null"] },
          scan: {
            bsonType: ["object", "null"],
            required: ["scan_id", "generation", "mode", "source_epoch", "next_page_index"],
            properties: {
              scan_id: { bsonType: "string" },
              generation: { bsonType: "int" },
              mode: { enum: ["baseline", "incremental"] },
              source_epoch: { bsonType: "string" },
              next_page_index: { bsonType: "int" },
              request: { bsonType: ["object", "null"] },
              completed: { bsonType: ["object", "null"] },
            },
          },
        },
      },
    },
    indexes: [
      { key: { account_id: 1 }, name: "uid_checkpoint_account", unique: true },
      { key: { owner_id: 1, account_id: 1 }, name: "idx_checkpoint_owner" },
    ],
  },
  {
    name: COLLECTIONS.syncStage,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: [
          "owner_id",
          "account_id",
          "generation",
          "scan_id",
          "page_index",
          "upserts",
          "removals",
        ],
        properties: {
          owner_id: { bsonType: "string" },
          account_id: { bsonType: "string" },
          generation: { bsonType: "int" },
          scan_id: { bsonType: "string" },
          page_index: { bsonType: "int" },
          upserts: { bsonType: "array", maxItems: 100 },
          removals: { bsonType: "array", maxItems: 100 },
        },
      },
    },
    indexes: [
      {
        key: { account_id: 1, generation: 1, scan_id: 1, page_index: 1 },
        name: "uid_stage_page",
        unique: true,
      },
    ],
  },
  {
    name: COLLECTIONS.deletionLedger,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["account_id", "owner_id", "deleted_at"],
        properties: {
          account_id: { bsonType: "string" },
          owner_id: { bsonType: "string" },
          deleted_at: { bsonType: "date" },
        },
      },
    },
    indexes: [{ key: { account_id: 1 }, name: "uid_deletion_account", unique: true }],
  },
  {
    name: COLLECTIONS.systemMeta,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["_id", "version", "updated_at"],
        properties: {
          _id: { bsonType: "string" },
          version: { bsonType: "int" },
          updated_at: { bsonType: "date" },
        },
      },
    },
    indexes: [],
  },
  {
    name: COLLECTIONS.workerHeartbeat,
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["_id", "beat_at"],
        properties: { _id: { bsonType: "string" }, beat_at: { bsonType: "date" } },
      },
    },
    indexes: [],
  },
];
