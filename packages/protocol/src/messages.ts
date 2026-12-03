/**
 * Wire format (the standard y-websocket protocol, so stock Yjs clients work):
 *   every WebSocket binary message = varUint(messageType) + payload
 *
 *   MessageType.sync       payload = varUint(SyncStep) + varUint8Array(data)
 *     SyncStep.step1  data = sender's state vector ("here is what I have")
 *     SyncStep.step2  data = update with everything the receiver lacks
 *     SyncStep.update data = an incremental document update
 *   MessageType.awareness  payload = varUint8Array(awareness update)
 *   MessageType.queryAwareness  no payload; reply with all awareness states
 */
export const MessageType = {
  sync: 0,
  awareness: 1,
  auth: 2,
  queryAwareness: 3,
} as const;
export type MessageType = (typeof MessageType)[keyof typeof MessageType];

export const SyncStep = {
  step1: 0,
  step2: 1,
  update: 2,
} as const;
export type SyncStep = (typeof SyncStep)[keyof typeof SyncStep];

/** Phase 1 uses one hard-coded document until projects exist (Phase 3). */
export const DEMO_FILE_ID = "demo";
