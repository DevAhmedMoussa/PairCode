/** Numbers from docs/SPEC.md, shared so client and server never disagree. */
export const LIMITS = {
  maxUpdatesPerSecondPerConnection: 50,
  maxDocumentBytes: 2 * 1024 * 1024,
  maxEditorsPerRoom: 10,
  maxFilesPerProject: 2000,
  maxPathLength: 512,
  /** Above this buffered amount, drop awareness (ephemeral) but never doc updates. */
  backpressureSoftBytes: 1 * 1024 * 1024,
  /** Above this buffered amount, close the socket. */
  backpressureHardBytes: 8 * 1024 * 1024,
} as const;

export const TIMINGS = {
  heartbeatIntervalMs: 25_000,
  missedPongsBeforeDrop: 2,
  reconnectMinMs: 500,
  reconnectMaxMs: 10_000,
  awarenessThrottleMs: 50,
  clientBatchMs: 16,
  persistFlushMs: 500,
  persistFlushMaxUpdates: 100,
  persistLockTtlMs: 10_000,
  docUnloadIdleMs: 60_000,
  wsJwtTtlSeconds: 5 * 60,
} as const;

/** WebSocket close codes in the private 4000-4999 range. */
export const CLOSE_CODES = {
  /** Server is shutting down; reconnect immediately (to another instance). */
  reconnect: 4000,
  unauthorized: 4001,
  forbidden: 4003,
  rateLimited: 4008,
  tooLarge: 4009,
  /** The room already has the maximum number of editors. */
  roomFull: 4010,
  /** Malformed message or invalid room name. */
  badRequest: 4400,
} as const;

/** Largest single WebSocket message the sync server accepts. */
export const MAX_MESSAGE_BYTES = LIMITS.maxDocumentBytes;
