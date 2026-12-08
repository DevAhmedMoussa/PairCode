import { Redis } from "ioredis";

/**
 * Pub/sub between sync instances (spec "Horizontal scaling"). Two implementations: Redis
 * (production) and an in-process hub (tests, and the bridge's unit tests run several
 * "instances" in one process).
 */
export interface Bus {
  publish(channel: string, message: Uint8Array): Promise<void>;
  subscribe(channel: string): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  /** Every message on a subscribed channel, our own publications included (like Redis). */
  onMessage(handler: (channel: string, message: Uint8Array) => void): void;
  /** After the connection to the bus comes back: messages may have been missed meanwhile. */
  onReconnect(handler: () => void): void;
  close(): Promise<void>;
}

/**
 * The persistence lock (spec "Single writer"): `persist:{docName}` holds the id of the
 * instance allowed to write that document to Postgres, with a TTL renewed while active.
 */
export interface LockService {
  /** Takes the lock if it is free, or extends it if `owner` already has it. */
  hold(key: string, owner: string, ttlMs: number): Promise<boolean>;
  /** Releases the lock only if `owner` still has it. */
  release(key: string, owner: string): Promise<void>;
}

// --- In-process implementations ------------------------------------------------------

/** Connects any number of MemoryBus instances, as if they shared one Redis. */
export class MemoryHub {
  private readonly buses = new Set<MemoryBus>();
  /** While true, publications are lost (to test that instances still converge). */
  dropping = false;

  bus(): MemoryBus {
    const bus = new MemoryBus(this);
    this.buses.add(bus);
    return bus;
  }

  /** @internal */
  deliver(channel: string, message: Uint8Array): void {
    if (this.dropping) return;
    // Asynchronous, like a network hop: a publisher never re-enters itself synchronously.
    setImmediate(() => {
      for (const bus of this.buses) bus.receive(channel, message);
    });
  }

  /** @internal */
  remove(bus: MemoryBus): void {
    this.buses.delete(bus);
  }
}

export class MemoryBus implements Bus {
  private readonly channels = new Set<string>();
  private readonly handlers: Array<(channel: string, message: Uint8Array) => void> = [];
  private readonly reconnectHandlers: Array<() => void> = [];
  private closed = false;

  constructor(private readonly hub: MemoryHub) {}

  async publish(channel: string, message: Uint8Array): Promise<void> {
    if (this.closed) throw new Error("bus closed");
    this.hub.deliver(channel, message);
  }
  async subscribe(channel: string): Promise<void> {
    this.channels.add(channel);
  }
  async unsubscribe(channel: string): Promise<void> {
    this.channels.delete(channel);
  }
  onMessage(handler: (channel: string, message: Uint8Array) => void): void {
    this.handlers.push(handler);
  }
  onReconnect(handler: () => void): void {
    this.reconnectHandlers.push(handler);
  }
  /** Test helper: behave as if the connection to Redis dropped and came back. */
  simulateReconnect(): void {
    for (const handler of this.reconnectHandlers) handler();
  }
  /** @internal */
  receive(channel: string, message: Uint8Array): void {
    if (this.closed || !this.channels.has(channel)) return;
    for (const handler of this.handlers) handler(channel, message);
  }
  async close(): Promise<void> {
    this.closed = true;
    this.hub.remove(this);
  }
}

export class MemoryLocks implements LockService {
  private readonly locks = new Map<string, { owner: string; expiresAt: number }>();

  async hold(key: string, owner: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const current = this.locks.get(key);
    if (current && current.expiresAt > now && current.owner !== owner) return false;
    this.locks.set(key, { owner, expiresAt: now + ttlMs });
    return true;
  }
  async release(key: string, owner: string): Promise<void> {
    if (this.locks.get(key)?.owner === owner) this.locks.delete(key);
  }
  /** Test helper: who holds `key` right now (null if free or expired). */
  ownerOf(key: string): string | null {
    const current = this.locks.get(key);
    return current && current.expiresAt > Date.now() ? current.owner : null;
  }
}

// --- Redis implementations -----------------------------------------------------------

/**
 * Two connections, because a Redis connection in subscriber mode can't run other commands.
 * ioredis re-subscribes by itself after a reconnect; we only need to tell the bridge, which
 * then re-runs its catch-up handshake for every loaded room.
 */
export class RedisBus implements Bus {
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly reconnectHandlers: Array<() => void> = [];

  constructor(url: string) {
    // A command waits at most this many reconnection attempts before failing, so publish
    // errors surface (and are counted) instead of queueing forever while Redis is down.
    // Auto-pipelining sends every publish issued in one event-loop tick as one write.
    this.pub = new Redis(url, { maxRetriesPerRequest: 2, enableAutoPipelining: true });
    this.sub = new Redis(url, { maxRetriesPerRequest: 2 });
    for (const client of [this.pub, this.sub]) {
      client.on("error", (err: Error) => console.error("[redis]", err.message));
    }
    let ready = false;
    this.sub.on("ready", () => {
      if (ready) for (const handler of this.reconnectHandlers) handler();
      ready = true;
    });
  }

  async publish(channel: string, message: Uint8Array): Promise<void> {
    await this.pub.publish(
      channel,
      Buffer.from(message.buffer, message.byteOffset, message.length),
    );
  }
  async subscribe(channel: string): Promise<void> {
    await this.sub.subscribe(channel);
  }
  async unsubscribe(channel: string): Promise<void> {
    await this.sub.unsubscribe(channel);
  }
  onMessage(handler: (channel: string, message: Uint8Array) => void): void {
    this.sub.on("messageBuffer", (channel: Buffer, message: Buffer) => {
      handler(
        channel.toString(),
        new Uint8Array(message.buffer, message.byteOffset, message.length),
      );
    });
  }
  onReconnect(handler: () => void): void {
    this.reconnectHandlers.push(handler);
  }
  /** The command connection, shared with the lock service. */
  get commands(): Redis {
    return this.pub;
  }
  async close(): Promise<void> {
    await Promise.allSettled([this.sub.quit(), this.pub.quit()]);
  }
}

// Extend only if the value is still ours; take it with SET NX otherwise.
const HOLD_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
if current then return 0 end
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
return 0`;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

/** `persist:{docName}` locks: SET NX PX to take, compare-and-extend to renew. Atomic in Lua. */
export class RedisLocks implements LockService {
  constructor(private readonly redis: Redis) {}

  async hold(key: string, owner: string, ttlMs: number): Promise<boolean> {
    return (await this.redis.eval(HOLD_SCRIPT, 1, key, owner, String(ttlMs))) === 1;
  }
  async release(key: string, owner: string): Promise<void> {
    await this.redis.eval(RELEASE_SCRIPT, 1, key, owner);
  }
}
