import * as Y from "yjs";
import { CLOSE_CODES, LIMITS } from "@paircode/protocol";

/**
 * Limits from the spec's reliability rules, enforced per connection and per room:
 *   - 50 updates per second per connection (close 4008);
 *   - 2 MB per document (close 4009);
 *   - 10 editors per room (close 4010; viewers don't count);
 *   - backpressure: above 1 MB buffered, drop awareness for that socket; above 8 MB, drop
 *     the socket.
 */
export type RoomLimits = {
  maxUpdatesPerSecond: number;
  maxDocumentBytes: number;
  maxEditors: number;
};

export const DEFAULT_ROOM_LIMITS: RoomLimits = {
  maxUpdatesPerSecond: LIMITS.maxUpdatesPerSecondPerConnection,
  maxDocumentBytes: LIMITS.maxDocumentBytes,
  maxEditors: LIMITS.maxEditorsPerRoom,
};

/**
 * Token bucket: holds up to `rate` tokens and refills `rate` per second. A burst (a paste,
 * the handshake after an offline period) can use the whole second's allowance at once; a
 * sustained rate above the limit can't.
 */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly rate: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.tokens = rate;
    this.last = this.now();
  }

  take(): boolean {
    const now = this.now();
    this.tokens = Math.min(this.rate, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/**
 * Size of a document, kept cheaply. Encoding the whole document on every keystroke would
 * be expensive, so we keep an upper bound (last exact size + bytes of updates since) and
 * re-measure only when that bound would cross the limit. Deletions shrink the real size,
 * so the estimate never under-counts.
 */
export class DocSize {
  private bytes: number;

  constructor(
    private readonly doc: Y.Doc,
    private readonly max: number,
  ) {
    this.bytes = Y.encodeStateAsUpdate(doc).length;
  }

  /** Current estimate, for the docs_in_memory_bytes metric. */
  get estimate(): number {
    return this.bytes;
  }

  /** Whether an update of this size may be applied. */
  allows(updateBytes: number): boolean {
    if (this.bytes + updateBytes <= this.max) return true;
    this.bytes = Y.encodeStateAsUpdate(this.doc).length;
    return this.bytes + updateBytes <= this.max;
  }

  /** Counts an update that was applied (from any source). */
  grow(updateBytes: number): void {
    this.bytes += updateBytes;
  }
}

export type SendVerdict = "send" | "drop" | "close";

/** What to do with a message, given how much is already queued on the socket. */
export function backpressure(
  bufferedBytes: number,
  ephemeral: boolean,
  soft: number = LIMITS.backpressureSoftBytes,
  hard: number = LIMITS.backpressureHardBytes,
): SendVerdict {
  if (bufferedBytes > hard) return "close";
  if (ephemeral && bufferedBytes > soft) return "drop";
  return "send";
}

/** Errors that end a connection with a specific close code. */
export class CloseError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export class RateLimitedError extends CloseError {
  constructor() {
    super(CLOSE_CODES.rateLimited, "too many updates");
  }
}

export class TooLargeError extends CloseError {
  constructor() {
    super(CLOSE_CODES.tooLarge, "document too large");
  }
}

export class RoomFullError extends CloseError {
  constructor() {
    super(CLOSE_CODES.roomFull, "room is full");
  }
}
