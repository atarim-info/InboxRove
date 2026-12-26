import {
  ConnectorError,
  type HealthCode,
  type MailConnector,
  type PageRequest,
  type SyncPage,
} from "@inboxrove/connector-contract";

interface State {
  readonly epoch: number;
  readonly known: readonly number[];
  readonly upserts: readonly number[];
  readonly removals: readonly number[];
  readonly isCompared: boolean;
}

const PAGE_SIZE = 2;

/** A mailbox in memory with pages of two rows, so that a small mailbox has many pages. */
export class SmallPageMailbox {
  epoch = 1;
  failure: HealthCode | undefined;
  /** The unread state of each UID. */
  readonly messages = new Map<number, boolean>();
  private nextUid = 1;

  constructor(private readonly now: () => Date) {}

  deliver(count: number): void {
    for (let index = 0; index < count; index += 1) {
      this.messages.set(this.nextUid, true);
      this.nextUid += 1;
    }
  }

  startNewEpoch(): void {
    const states = [...this.messages.values()];
    this.messages.clear();
    this.epoch += 1;
    this.nextUid = 1;
    for (const unread of states) {
      this.messages.set(this.nextUid, unread);
      this.nextUid += 1;
    }
  }

  connect(): MailConnector {
    return {
      capabilities: () => ({
        authenticationModes: ["password"],
        metadataFields: ["from", "to", "subject", "receivedAt", "unread"],
        externalLinkSupport: false,
      }),
      testConnection: async () => ({ status: "supported" }),
      closeOrCancel: async () => undefined,
      beginBaseline: async () => {
        this.check();
        const uids = [...this.messages.keys()];
        const state = { epoch: this.epoch, known: uids, upserts: uids, removals: [] };
        return {
          value: JSON.stringify({ ...state, isCompared: false }),
          sourceEpoch: String(this.epoch),
        };
      },
      readPage: async (request) => this.readPage(request),
    };
  }

  private check(): void {
    if (this.failure) throw new ConnectorError(this.failure);
  }

  private readPage(request: PageRequest): SyncPage {
    this.check();
    let state = JSON.parse(
      request.kind === "baseline"
        ? request.session.value
        : request.kind === "cursor"
          ? request.cursor
          : request.continuation,
    ) as State;
    if (state.epoch !== this.epoch) throw new ConnectorError("cursor_invalid");
    if (request.kind === "cursor") state = this.compare(state, [...this.messages.keys()]);
    else if (!state.isCompared && state.upserts.length === 0) {
      const known = new Set(state.known);
      state = this.compare(
        state,
        [...this.messages.keys()].filter((uid) => !known.has(uid)),
      );
    }

    const removals = state.removals.slice(0, PAGE_SIZE);
    const uids = state.upserts.slice(0, PAGE_SIZE - removals.length);
    const next: State = {
      ...state,
      upserts: state.upserts.slice(uids.length),
      removals: state.removals.slice(removals.length),
    };
    const content = {
      upserts: uids.flatMap((uid) => {
        const unread = this.messages.get(uid);
        if (unread === undefined) return [];
        return [
          {
            sourceKey: String(uid),
            receivedAt: this.now(),
            dateIsFallback: false,
            from: "sender@example.test",
            to: "owner@example.test",
            subject: `Mail ${uid}`,
            unread,
          },
        ];
      }),
      removals: removals.map(String),
      sourceEpoch: String(this.epoch),
    };
    const value = JSON.stringify(next);
    return next.isCompared && next.upserts.length + next.removals.length === 0
      ? { ...content, completedCursor: value, truncated: false }
      : { ...content, continuation: value };
  }

  private compare(state: State, upserts: readonly number[]): State {
    return {
      ...state,
      known: [...this.messages.keys()],
      upserts,
      removals: state.known.filter((uid) => !this.messages.has(uid)),
      isCompared: true,
    };
  }
}
