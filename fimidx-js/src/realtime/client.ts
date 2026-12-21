import type {
  RealtimeEventData,
  RealtimeEventMap,
  RealtimeEventName,
  RealtimeEventSchema,
} from './events.js';
import {
  isRealtimeTerminalCloseCode,
  kRealtimeCloseCodes,
  kRealtimeProtocol,
  type RealtimeClientFrame,
  type RealtimeCursor,
  type RealtimeErrorCode,
  type RealtimePresenceMember,
  type RealtimeSender,
  type RealtimeServerFrame,
} from './protocol.js';

export type RealtimeStatus =
  'idle' | 'connecting' | 'open' | 'reconnecting' | 'ended';

export interface RealtimeEndReason {
  /** Close code from the server, when it ended the connection. */
  code?: number;
  reason:
    | 'closed'
    | 'unauthorized'
    | 'max_attempts'
    | 'terminal_close'
    | (string & {});
  message?: string;
}

/** The subset of the WebSocket API the client uses (browser, undici or ws). */
export interface RealtimeWebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: {data: unknown}) => void) | null;
  onclose: ((event: {code: number; reason: string}) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type RealtimeWebSocketConstructor = new (
  url: string,
  protocols: string[],
) => RealtimeWebSocketLike;

export interface RealtimeReconnectOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  /** Consecutive failed attempts before ending; resets once authenticated. */
  maxAttempts?: number;
  /** Minimum wait after a 4429 close. */
  rateLimitedDelayMs?: number;
}

export interface RealtimeQueueOptions {
  maxMessages?: number;
  maxBytes?: number;
  /** Must stay below the server's 15-minute deduplication window. */
  maxAgeMs?: number;
}

export interface RealtimeClientOptions {
  url: string | (() => string);
  /**
   * Fetches a fresh connection token from your backend. Return `null` when
   * the user may no longer connect; the client then ends with
   * `unauthorized`. Throwing counts as a failed attempt and is retried.
   */
  getToken: () => Promise<string | null> | string | null;
  /** Defaults to `globalThis.WebSocket`. */
  WebSocket?: RealtimeWebSocketConstructor;
  reconnect?: RealtimeReconnectOptions;
  /** Refresh this long before expiry (at most half the token lifetime). */
  refreshLeadMs?: number;
  /** Bounds for publishes sent with `{queue: true}` while offline. */
  queue?: RealtimeQueueOptions;
  /** Connect immediately. Defaults to true. */
  autoConnect?: boolean;
  onError?: (error: unknown) => void;
}

export class RealtimeRequestError extends Error {
  override name = 'RealtimeRequestError';
  constructor(
    readonly code:
      | RealtimeErrorCode
      | 'offline'
      | 'disconnected'
      | 'ended'
      | 'queue_full'
      | 'expired'
      | 'identity_changed'
      | 'not_joined'
      | 'invalid_event',
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface RealtimeMessage<T = unknown> {
  room: string;
  event: string;
  data: T;
  /** Absent for ephemeral events. */
  seq?: string;
  from: RealtimeSender;
}

export interface RealtimePublishOptions {
  /** Stable ID for retries; generated when omitted. */
  id?: string;
  /** Not sequenced, stored or retried (cursors, typing). */
  ephemeral?: boolean;
  /** Deliver to this connection too. */
  echo?: boolean;
  /** Hold while offline and send after reconnecting, within queue bounds. */
  queue?: boolean;
}

export interface RealtimeResyncEvent {
  room: string;
  /** `reconnect`, `epoch`, `redis-recovered`, ... */
  reason: string;
}

export interface RealtimeLeftEvent {
  room: string;
  code?: number;
  reason?: string;
}

type Listener<T> = (value: T) => void;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRoom = RealtimeRoom<any>;

class Emitter<T> {
  private listeners = new Set<Listener<T>>();
  on(listener: Listener<T>) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(value: T, onError?: (error: unknown) => void) {
    for (const listener of [...this.listeners]) {
      try {
        listener(value);
      } catch (error) {
        onError?.(error);
      }
    }
  }
}

interface PendingRequest {
  resolve: (frame: RealtimeServerFrame) => void;
  reject: (error: RealtimeRequestError) => void;
}

interface OutgoingPublish {
  frame: Extract<RealtimeClientFrame, {op: 'publish'}>;
  bytes: number;
  queuedAt: number;
  queue: boolean;
  resolve: (result: {seq?: string}) => void;
  reject: (error: RealtimeRequestError) => void;
  sent: boolean;
}

const kDefaultReconnect: Required<RealtimeReconnectOptions> = {
  initialDelayMs: 500,
  maxDelayMs: 30_000,
  maxAttempts: Number.POSITIVE_INFINITY,
  rateLimitedDelayMs: 5_000,
};

const kDefaultQueue: Required<RealtimeQueueOptions> = {
  maxMessages: 100,
  maxBytes: 256 * 1024,
  maxAgeMs: 60_000,
};

function randomId() {
  const crypto = (globalThis as {crypto?: {randomUUID?: () => string}}).crypto;
  if (crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

function byteLength(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value ?? null)).length;
}

/** Reads `sub` and `pid` without verifying; only to detect identity changes. */
function tokenIdentity(token: string) {
  try {
    const part = token.split('.')[1] ?? '';
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json =
      typeof atob === 'function'
        ? new TextDecoder().decode(
            Uint8Array.from(atob(base64), c => c.charCodeAt(0)),
          )
        : '';
    const claims = JSON.parse(json) as {sub?: string; pid?: string};
    return `${claims.pid ?? ''}\u0000${claims.sub ?? ''}`;
  } catch {
    return undefined;
  }
}

export class RealtimeRoom<M extends RealtimeEventMap = RealtimeEventMap> {
  /** `joining` until the server confirms; `left` after leave or removal. */
  state: 'joining' | 'joined' | 'left' = 'joining';
  /** Latest known position, from `joined`, messages and cursors. */
  cursor?: RealtimeCursor;
  /**
   * Who is here, one entry per user across their tabs, sorted by `sub`.
   * Undefined when presence isn't enabled for this room and token.
   */
  presence?: RealtimePresenceMember[];
  /** @internal The state to re-announce after a reconnect. */
  localPresence?: Record<string, unknown>;
  /** @internal The last join asked the server to resume from `cursor`. */
  resumeRequested = false;

  private readonly members = new Map<string, RealtimePresenceMember>();
  private readonly presenceEvents = new Emitter<RealtimePresenceMember[]>();
  private readonly handlers = new Map<string, Emitter<RealtimeMessage>>();
  private readonly anyMessage = new Emitter<RealtimeMessage>();
  private readonly resync = new Emitter<RealtimeResyncEvent>();
  private readonly leftEvents = new Emitter<RealtimeLeftEvent>();
  private readonly joinedEvents = new Emitter<RealtimeRoom<M>>();
  /** @internal */
  everJoined = false;

  constructor(
    readonly name: string,
    private readonly client: RealtimeClient,
    private readonly events?: M,
  ) {}

  /** Typed handler for one event. Invalid payloads are dropped. */
  on<K extends RealtimeEventName<M>>(
    event: K,
    handler: (
      data: RealtimeEventData<M, K>,
      message: RealtimeMessage<RealtimeEventData<M, K>>,
    ) => void,
  ) {
    let emitter = this.handlers.get(event);
    if (!emitter) {
      emitter = new Emitter();
      this.handlers.set(event, emitter);
    }
    return emitter.on(message =>
      handler(
        message.data as RealtimeEventData<M, K>,
        message as RealtimeMessage<RealtimeEventData<M, K>>,
      ),
    );
  }

  onMessage(handler: Listener<RealtimeMessage>) {
    return this.anyMessage.on(handler);
  }

  /** The app must refetch its snapshot: live messages may have been missed. */
  onResync(handler: Listener<RealtimeResyncEvent>) {
    return this.resync.on(handler);
  }

  /** The server removed this membership (kick, revocation, denied join). */
  onLeft(handler: Listener<RealtimeLeftEvent>) {
    return this.leftEvents.on(handler);
  }

  onJoined(handler: Listener<RealtimeRoom<M>>) {
    return this.joinedEvents.on(handler);
  }

  /** Called with the full member list whenever it changes. */
  onPresence(handler: Listener<RealtimePresenceMember[]>) {
    return this.presenceEvents.on(handler);
  }

  /**
   * Retained events, oldest first. Pass the first item's `seq` as `before` to
   * page back. `gap` means events in range are missing (deleted or lost), so
   * the list is not a complete record.
   */
  history(options: {before?: string; limit?: number} = {}) {
    return this.client._history(this, options);
  }

  /**
   * Sets this connection's presence state (replacing the previous one). It is
   * re-announced after reconnects. Resolves once the server accepts it, or
   * immediately when offline, since it is sent once the room is joined.
   */
  setPresence(state: Record<string, unknown>) {
    return this.client._setPresence(this, state);
  }

  publish<K extends RealtimeEventName<M>>(
    event: K,
    data: RealtimeEventData<M, K>,
    options: RealtimePublishOptions = {},
  ): Promise<{seq?: string}> {
    const schema = this.events?.[event] as
      RealtimeEventSchema<unknown> | undefined;
    if (schema) {
      try {
        schema.parse(data);
      } catch (error) {
        return Promise.reject(
          new RealtimeRequestError(
            'invalid_event',
            `Invalid "${event}" payload: ${String(error)}`,
            false,
          ),
        );
      }
    }
    return this.client._publish(this, event, data, options);
  }

  leave() {
    return this.client._leave(this);
  }

  /** @internal */
  _deliver(message: RealtimeMessage, onError: (error: unknown) => void) {
    if (message.seq && this.cursor) {
      this.cursor = {epoch: this.cursor.epoch, seq: message.seq};
    }
    const schema = this.events?.[message.event] as
      RealtimeEventSchema<unknown> | undefined;
    let data = message.data;
    if (schema) {
      try {
        data = schema.parse(message.data);
      } catch (error) {
        onError(
          new RealtimeRequestError(
            'invalid_event',
            `Dropped invalid "${message.event}" in ${this.name}: ${String(error)}`,
            false,
          ),
        );
        return;
      }
    }
    const typed = {...message, data};
    this.handlers.get(message.event)?.emit(typed, onError);
    this.anyMessage.emit(typed, onError);
  }

  /** @internal */
  _joined(
    frame: Extract<RealtimeServerFrame, {op: 'joined'}>,
    onError: (error: unknown) => void,
  ) {
    const rejoined = this.everJoined;
    const requestedResume = this.resumeRequested;
    this.resumeRequested = false;
    this.state = 'joined';
    this.everJoined = true;
    // A resumed join replays every event after the cursor, so the cursor only
    // advances as those events arrive. Otherwise it is the room's position now.
    if (!frame.resumed) this.cursor = {epoch: frame.epoch, seq: frame.seq};
    this.members.clear();
    for (const member of frame.presence ?? []) {
      this.members.set(member.sub, member);
    }
    this.presence = frame.presence ? this.sortedMembers() : undefined;
    this.presenceEvents.emit(this.presence ?? [], onError);
    this.joinedEvents.emit(this, onError);
    // A refused resume is followed by the server's own resync_required.
    if (rejoined && !frame.resumed && !requestedResume) {
      this.resync.emit({room: this.name, reason: 'reconnect'}, onError);
    }
  }

  /** @internal */
  _presenceDiff(
    frame: Extract<RealtimeServerFrame, {op: 'presence.diff'}>,
    onError: (error: unknown) => void,
  ) {
    if (this.presence === undefined) return;
    for (const leave of frame.leaves) {
      const member = this.members.get(leave.sub);
      if (!member) continue;
      const connectionIds = member.connectionIds.filter(
        id => id !== leave.connectionId,
      );
      if (connectionIds.length) {
        this.members.set(leave.sub, {...member, connectionIds});
      } else {
        this.members.delete(leave.sub);
      }
    }
    for (const member of [...frame.joins, ...frame.updates]) {
      this.members.set(member.sub, member);
    }
    this.presence = this.sortedMembers();
    this.presenceEvents.emit(this.presence, onError);
  }

  private sortedMembers() {
    return [...this.members.values()].sort((a, b) =>
      a.sub < b.sub ? -1 : a.sub > b.sub ? 1 : 0,
    );
  }

  /** @internal */
  _cursor(seq: string) {
    if (this.cursor) this.cursor = {epoch: this.cursor.epoch, seq};
  }

  /** @internal */
  _resync(reason: string, onError: (error: unknown) => void) {
    this.resync.emit({room: this.name, reason}, onError);
  }

  /** @internal */
  _left(event: RealtimeLeftEvent, onError: (error: unknown) => void) {
    this.state = 'left';
    this.members.clear();
    this.presence = undefined;
    this.leftEvents.emit(event, onError);
  }
}

/**
 * A multiplexed realtime connection. Reconnects with backoff and jitter,
 * refreshes tokens without reconnecting and rejoins rooms. Stops on terminal
 * close codes.
 */
export class RealtimeClient {
  status: RealtimeStatus = 'idle';
  connectionId?: string;
  endReason?: RealtimeEndReason;
  /** Milliseconds since the epoch. */
  expiresAt?: number;

  private ws?: RealtimeWebSocketLike;
  private readonly statusEvents = new Emitter<RealtimeStatus>();
  private readonly rooms = new Map<string, AnyRoom>();
  private readonly pending = new Map<string, PendingRequest>();
  private outbox: OutgoingPublish[] = [];
  private attempts = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private identity?: string;
  private nextRequest = 0;
  private generation = 0;
  private readonly reconnectOptions: Required<RealtimeReconnectOptions>;
  private readonly queueOptions: Required<RealtimeQueueOptions>;
  private readonly WebSocketImpl: RealtimeWebSocketConstructor;

  constructor(private readonly options: RealtimeClientOptions) {
    this.reconnectOptions = {...kDefaultReconnect, ...options.reconnect};
    this.queueOptions = {...kDefaultQueue, ...options.queue};
    const impl =
      options.WebSocket ??
      (globalThis as {WebSocket?: RealtimeWebSocketConstructor}).WebSocket;
    if (!impl) {
      throw new Error(
        'No WebSocket implementation; pass one as options.WebSocket',
      );
    }
    this.WebSocketImpl = impl;
    if (options.autoConnect !== false) this.connect();
  }

  onStatus(listener: Listener<RealtimeStatus>) {
    return this.statusEvents.on(listener);
  }

  /** Resolves once authenticated; rejects if the client ends first. */
  whenOpen(): Promise<void> {
    if (this.status === 'open') return Promise.resolve();
    if (this.status === 'ended') {
      return Promise.reject(this.endedError());
    }
    return new Promise((resolve, reject) => {
      const off = this.onStatus(status => {
        if (status === 'open') {
          off();
          resolve();
        } else if (status === 'ended') {
          off();
          reject(this.endedError());
        }
      });
    });
  }

  connect() {
    if (this.status !== 'idle' && this.status !== 'ended') return;
    this.endReason = undefined;
    this.attempts = 0;
    this.setStatus('connecting');
    void this.open();
  }

  /** Closes for good. Rooms and queued publishes are dropped. */
  close() {
    this.end({reason: 'closed'});
  }

  room<M extends RealtimeEventMap = RealtimeEventMap>(
    name: string,
    options: {events?: M} = {},
  ): RealtimeRoom<M> {
    const existing = this.rooms.get(name);
    if (existing && existing.state !== 'left') {
      return existing as unknown as RealtimeRoom<M>;
    }
    const room = new RealtimeRoom<M>(name, this, options.events);
    this.rooms.set(name, room);
    if (this.status === 'open') this.sendJoin(room);
    return room;
  }

  // --- Internals used by rooms ---

  /** @internal */
  _publish(
    room: AnyRoom,
    event: string,
    data: unknown,
    options: RealtimePublishOptions,
  ): Promise<{seq?: string}> {
    if (this.status === 'ended') return Promise.reject(this.endedError());
    if (room.state === 'left') {
      return Promise.reject(
        new RealtimeRequestError('not_joined', 'Room was left', false),
      );
    }

    const frame: Extract<RealtimeClientFrame, {op: 'publish'}> = {
      op: 'publish',
      id: options.id ?? randomId(),
      room: room.name,
      event,
      data,
      ...(options.ephemeral ? {ephemeral: true} : {}),
      ...(options.echo ? {echo: true} : {}),
    };
    const online = this.status === 'open' && room.state === 'joined';
    const queue = Boolean(options.queue) && !options.ephemeral;
    if (!online && !queue) {
      return Promise.reject(
        new RealtimeRequestError(
          'offline',
          'Not connected; pass {queue: true} to send after reconnecting',
          true,
        ),
      );
    }

    return new Promise((resolve, reject) => {
      const item: OutgoingPublish = {
        frame,
        bytes: byteLength(data),
        queuedAt: Date.now(),
        queue,
        resolve,
        reject,
        sent: false,
      };
      if (!online) {
        const error = this.admitToQueue(item);
        if (error) return reject(error);
      }
      this.outbox.push(item);
      if (online) this.sendPublish(item);
    });
  }

  /** @internal */
  _setPresence(room: AnyRoom, state: Record<string, unknown>) {
    if (this.status === 'ended') return Promise.reject(this.endedError());
    if (room.state === 'left') {
      return Promise.reject(
        new RealtimeRequestError('not_joined', 'Room was left', false),
      );
    }
    room.localPresence = state;
    if (this.status !== 'open' || room.state !== 'joined') {
      return Promise.resolve();
    }
    return this.sendPresence(room);
  }

  /** @internal */
  async _history(room: AnyRoom, options: {before?: string; limit?: number}) {
    if (this.status === 'ended') throw this.endedError();
    if (room.state !== 'joined' || this.status !== 'open') {
      throw new RealtimeRequestError(
        'not_joined',
        'Join the room before reading history',
        true,
      );
    }
    const id = this.requestId('h');
    this.send({
      op: 'history',
      id,
      room: room.name,
      ...(options.before ? {before: options.before} : {}),
      ...(options.limit ? {limit: options.limit} : {}),
    });
    const frame = await this.request(id);
    if (frame.op !== 'history') {
      throw new RealtimeRequestError('unavailable', 'Unexpected reply', true);
    }
    return {
      items: frame.items,
      hasMore: frame.hasMore,
      gap: frame.gap === true,
    };
  }

  private sendPresence(room: AnyRoom) {
    const id = this.requestId('p');
    if (!this.send({
      op: 'presence.set',
      id,
      room: room.name,
      state: room.localPresence ?? {},
    })) {
      return Promise.resolve();
    }
    return this.request(id).then(() => undefined);
  }

  /** @internal */
  _leave(room: AnyRoom) {
    if (room.state === 'left') return Promise.resolve();
    room.state = 'left';
    this.rooms.delete(room.name);
    this.rejectOutbox(
      item => item.frame.room === room.name,
      () => new RealtimeRequestError('not_joined', 'Room was left', false),
    );
    if (this.status !== 'open') return Promise.resolve();
    const id = this.requestId('l');
    this.send({op: 'leave', id, room: room.name});
    return this.request(id).then(
      () => undefined,
      () => undefined,
    );
  }

  // --- Connection ---

  private async open() {
    const generation = ++this.generation;
    let token: string | null;
    try {
      token = await this.options.getToken();
    } catch (error) {
      this.options.onError?.(error);
      if (generation === this.generation) this.scheduleReconnect();
      return;
    }
    if (generation !== this.generation || this.status === 'ended') return;
    if (!token) return this.end({reason: 'unauthorized'});
    this.trackIdentity(token);

    const url =
      typeof this.options.url === 'function'
        ? this.options.url()
        : this.options.url;
    let ws: RealtimeWebSocketLike;
    try {
      ws = new this.WebSocketImpl(url, [kRealtimeProtocol]);
    } catch (error) {
      this.options.onError?.(error);
      this.scheduleReconnect();
      return;
    }

    this.ws = ws;
    ws.onopen = () => {
      if (this.ws === ws) ws.send(JSON.stringify({op: 'auth', token}));
    };
    ws.onmessage = event => {
      if (this.ws !== ws || typeof event.data !== 'string') return;
      let frame: RealtimeServerFrame;
      try {
        frame = JSON.parse(event.data) as RealtimeServerFrame;
      } catch (error) {
        this.options.onError?.(error);
        return;
      }
      this.onFrame(frame);
    };
    ws.onerror = () => {
      // A close event always follows.
    };
    ws.onclose = event => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.onSocketClosed(event.code, event.reason);
    };
  }

  private onSocketClosed(code: number, reason: string) {
    this.connectionId = undefined;
    this.clearRefresh();
    for (const [id, request] of this.pending) {
      this.pending.delete(id);
      request.reject(
        new RealtimeRequestError('disconnected', 'Connection closed', true),
      );
    }
    for (const room of this.rooms.values()) {
      if (room.state === 'joined') room.state = 'joining';
    }
    // In-flight publishes may or may not have been accepted. Queued ones are
    // resent with the same ID (the server dedupes); others reject so the
    // app can retry with that ID.
    this.rejectOutbox(
      item => !item.queue,
      item =>
        new RealtimeRequestError(
          'disconnected',
          `Connection closed before publish ${item.frame.id} was acknowledged`,
          true,
        ),
    );
    for (const item of this.outbox) item.sent = false;

    if (this.status === 'ended') return;
    if (isRealtimeTerminalCloseCode(code)) {
      return this.end({code, reason: 'terminal_close', message: reason});
    }

    if (code === kRealtimeCloseCodes.tokenExpired) {
      // A fresh token is fetched on every attempt.
      return this.scheduleReconnect(0);
    }
    if (code === kRealtimeCloseCodes.rateLimited) {
      return this.scheduleReconnect(
        Math.max(this.reconnectOptions.rateLimitedDelayMs, this.backoffMs()),
      );
    }
    this.scheduleReconnect();
  }

  private backoffMs() {
    const {initialDelayMs, maxDelayMs} = this.reconnectOptions;
    const base = Math.min(
      maxDelayMs,
      initialDelayMs * 2 ** Math.max(0, this.attempts - 1),
    );
    return base / 2 + Math.random() * (base / 2);
  }

  private scheduleReconnect(delayMs?: number) {
    if (this.status === 'ended') return;
    this.attempts++;
    if (this.attempts > this.reconnectOptions.maxAttempts) {
      return this.end({reason: 'max_attempts'});
    }
    this.setStatus('reconnecting');
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(
      () => void this.open(),
      delayMs ?? this.backoffMs(),
    );
  }

  private end(reason: RealtimeEndReason) {
    if (this.status === 'ended') return;
    this.generation++;
    this.endReason = reason;
    clearTimeout(this.reconnectTimer);
    this.clearRefresh();
    const ws = this.ws;
    this.ws = undefined;
    if (ws && ws.readyState <= 1) ws.close(1000, 'client closed');
    this.connectionId = undefined;
    for (const [id, request] of this.pending) {
      this.pending.delete(id);
      request.reject(this.endedError());
    }
    this.rejectOutbox(
      () => true,
      () => this.endedError(),
    );
    for (const room of this.rooms.values()) {
      room._left(
        {room: room.name, code: reason.code, reason: reason.reason},
        this.reportError,
      );
    }
    this.rooms.clear();
    this.setStatus('ended');
  }

  private endedError() {
    return new RealtimeRequestError(
      'ended',
      `Realtime client ended: ${this.endReason?.reason ?? 'closed'}`,
      false,
    );
  }

  private setStatus(status: RealtimeStatus) {
    if (this.status === status) return;
    this.status = status;
    this.statusEvents.emit(status, this.reportError);
  }

  private readonly reportError = (error: unknown) => {
    this.options.onError?.(error);
  };

  // --- Frames ---

  private onFrame(frame: RealtimeServerFrame) {
    switch (frame.op) {
      case 'authenticated':
        if (frame.id) {
          this.pending.get(frame.id)?.resolve(frame);
          this.pending.delete(frame.id);
          this.expiresAt = frame.expiresAt;
          this.scheduleRefresh();
          return;
        }
        return this.onAuthenticated(frame);
      case 'joined': {
        const room = this.rooms.get(frame.room);
        if (frame.id) {
          this.pending.get(frame.id)?.resolve(frame);
          this.pending.delete(frame.id);
        }
        if (!room || room.state === 'left') return;
        room._joined(frame, this.reportError);
        if (room.localPresence && frame.presence) {
          this.sendPresence(room).catch(this.reportError);
        }
        this.flushOutbox(room.name);
        return;
      }
      case 'left': {
        if (frame.id && this.pending.has(frame.id)) {
          this.pending.get(frame.id)?.resolve(frame);
          this.pending.delete(frame.id);
          return;
        }
        const room = this.rooms.get(frame.room);
        if (!room) return;
        this.rooms.delete(frame.room);
        this.rejectOutbox(
          item => item.frame.room === frame.room,
          () =>
            new RealtimeRequestError(
              'forbidden',
              `Removed from ${frame.room}: ${frame.reason ?? 'left'}`,
              false,
            ),
        );
        room._left(
          {room: frame.room, code: frame.code, reason: frame.reason},
          this.reportError,
        );
        return;
      }
      case 'message':
        this.rooms.get(frame.room)?._deliver(
          {
            room: frame.room,
            event: frame.event,
            data: frame.data,
            ...(frame.seq ? {seq: frame.seq} : {}),
            from: frame.from,
          },
          this.reportError,
        );
        return;
      case 'history':
        this.pending.get(frame.id)?.resolve(frame);
        this.pending.delete(frame.id);
        return;
      case 'presence.diff':
        this.rooms.get(frame.room)?._presenceDiff(frame, this.reportError);
        return;
      case 'cursor':
        this.rooms.get(frame.room)?._cursor(frame.seq);
        return;
      case 'resync_required':
        this.rooms
          .get(frame.room)
          ?._resync(frame.reason ?? 'server', this.reportError);
        return;
      case 'ack': {
        const index = this.outbox.findIndex(item => item.frame.id === frame.id);
        if (index >= 0) {
          const [item] = this.outbox.splice(index, 1);
          item.resolve(frame.seq ? {seq: frame.seq} : {});
          return;
        }
        this.pending.get(frame.id)?.resolve(frame);
        this.pending.delete(frame.id);
        return;
      }
      case 'error':
        return this.onErrorFrame(frame);
      default:
        return;
    }
  }

  private onAuthenticated(
    frame: Extract<RealtimeServerFrame, {op: 'authenticated'}>,
  ) {
    this.connectionId = frame.connectionId;
    this.expiresAt = frame.expiresAt;
    this.attempts = 0;
    this.scheduleRefresh();
    this.setStatus('open');
    for (const room of this.rooms.values()) {
      if (room.state !== 'left') this.sendJoin(room);
    }
  }

  private onErrorFrame(frame: Extract<RealtimeServerFrame, {op: 'error'}>) {
    const error = new RealtimeRequestError(
      frame.code,
      frame.message,
      frame.retryable,
      frame.retryAfterMs,
    );
    if (!frame.id) return this.options.onError?.(error);

    const index = this.outbox.findIndex(item => item.frame.id === frame.id);
    if (index >= 0) {
      const [item] = this.outbox.splice(index, 1);
      item.reject(error);
      return;
    }

    const pending = this.pending.get(frame.id);
    this.pending.delete(frame.id);
    if (pending) return pending.reject(error);
  }

  // --- Requests ---

  private requestId(prefix: string) {
    return `${prefix}${++this.nextRequest}`;
  }

  private request(id: string) {
    return new Promise<RealtimeServerFrame>((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
    });
  }

  private send(frame: RealtimeClientFrame) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(frame));
    return true;
  }

  private sendJoin(room: AnyRoom) {
    room.state = 'joining';
    const id = this.requestId('j');
    const resumeFrom = room.everJoined ? room.cursor : undefined;
    room.resumeRequested = Boolean(resumeFrom);
    if (
      !this.send({
        op: 'join',
        id,
        room: room.name,
        ...(resumeFrom ? {resumeFrom} : {}),
      })
    ) {
      return;
    }
    this.request(id).catch((error: RealtimeRequestError) => {
      if (error.code === 'disconnected' || error.code === 'ended') return;
      if (error.retryable) {
        // Rate limited or briefly unavailable: try again shortly.
        setTimeout(() => {
          if (this.status === 'open' && this.rooms.get(room.name) === room) {
            this.sendJoin(room);
          }
        }, error.retryAfterMs ?? this.reconnectOptions.initialDelayMs);
        return;
      }
      this.rooms.delete(room.name);
      this.rejectOutbox(
        item => item.frame.room === room.name,
        () => error,
      );
      room._left({room: room.name, reason: error.code}, this.reportError);
      this.options.onError?.(error);
    });
  }

  private sendPublish(item: OutgoingPublish) {
    if (this.send(item.frame)) item.sent = true;
  }

  private admitToQueue(item: OutgoingPublish) {
    this.expireQueue();
    const queued = this.outbox.filter(entry => entry.queue && !entry.sent);
    const bytes = queued.reduce((sum, entry) => sum + entry.bytes, 0);
    if (
      queued.length >= this.queueOptions.maxMessages ||
      bytes + item.bytes > this.queueOptions.maxBytes
    ) {
      return new RealtimeRequestError(
        'queue_full',
        'Offline publish queue is full',
        true,
      );
    }
    return undefined;
  }

  private expireQueue() {
    const cutoff = Date.now() - this.queueOptions.maxAgeMs;
    this.rejectOutbox(
      item => item.queue && !item.sent && item.queuedAt < cutoff,
      item =>
        new RealtimeRequestError(
          'expired',
          `Publish ${item.frame.id} expired before reconnecting`,
          false,
        ),
    );
  }

  private flushOutbox(room: string) {
    this.expireQueue();
    for (const item of this.outbox) {
      if (!item.sent && item.frame.room === room) this.sendPublish(item);
    }
  }

  private rejectOutbox(
    match: (item: OutgoingPublish) => boolean,
    error: (item: OutgoingPublish) => RealtimeRequestError,
  ) {
    const kept: OutgoingPublish[] = [];
    for (const item of this.outbox) {
      if (match(item)) item.reject(error(item));
      else kept.push(item);
    }
    this.outbox = kept;
  }

  private trackIdentity(token: string) {
    const identity = tokenIdentity(token);
    if (identity && this.identity && identity !== this.identity) {
      this.rejectOutbox(
        () => true,
        () =>
          new RealtimeRequestError(
            'identity_changed',
            'Signed-in user changed; queued publishes were discarded',
            false,
          ),
      );
    }
    if (identity) this.identity = identity;
  }

  // --- Token refresh ---

  private scheduleRefresh() {
    this.clearRefresh();
    if (!this.expiresAt) return;
    const remaining = this.expiresAt - Date.now();
    const lead = Math.min(this.options.refreshLeadMs ?? 60_000, remaining / 2);
    this.refreshTimer = setTimeout(
      () => void this.refresh(),
      Math.max(0, remaining - lead),
    );
  }

  private clearRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
  }

  private async refresh() {
    const generation = this.generation;
    let token: string | null;
    try {
      token = await this.options.getToken();
    } catch (error) {
      this.options.onError?.(error);
      // Retry until expiry; the server closes with 4001 if this keeps failing.
      if (this.expiresAt && this.expiresAt - Date.now() > 2_000) {
        this.refreshTimer = setTimeout(() => void this.refresh(), 1_000);
      }
      return;
    }
    if (generation !== this.generation || this.status !== 'open') return;
    if (!token) return this.end({reason: 'unauthorized'});

    const identity = tokenIdentity(token);
    if (identity && this.identity && identity !== this.identity) {
      // A different user: start over rather than letting the server close.
      this.trackIdentity(token);
      this.ws?.close(1000, 'identity changed');
      return;
    }

    const id = this.requestId('r');
    if (!this.send({op: 'auth.refresh', id, token})) return;
    this.request(id).catch((error: unknown) => {
      if (
        error instanceof RealtimeRequestError &&
        (error.code === 'disconnected' || error.code === 'ended')
      ) {
        return;
      }
      this.options.onError?.(error);
    });
  }
}

export function createRealtimeClient(options: RealtimeClientOptions) {
  return new RealtimeClient(options);
}
