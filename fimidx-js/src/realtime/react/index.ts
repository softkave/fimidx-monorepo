/**
 * React bindings for the realtime client, at `fimidx/realtime/react`.
 *
 * `react` is an optional peer dependency: nothing else in this package imports
 * it, so apps that don't use these hooks never need it installed.
 *
 * ```tsx
 * const client = createRealtimeClient({url, getToken});
 *
 * <RealtimeProvider client={client}>
 *   <Page id="123" />
 * </RealtimeProvider>
 *
 * function Page({id}: {id: string}) {
 *   const room = useRealtimeRoom(`page:${id}`, {events: pageEvents});
 *   useRealtimeEvent(room, 'page.updated', data => refetch(data.revision));
 *   useRealtimeResync(room, () => refetch());
 *   const members = usePresence(room);
 * }
 * ```
 */
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import type {
  RealtimeClient,
  RealtimeLeftEvent,
  RealtimeMessage,
  RealtimeResyncEvent,
  RealtimeRoom,
  RealtimeStatus,
} from '../client.js';
import type {
  RealtimeEventData,
  RealtimeEventMap,
  RealtimeEventName,
} from '../events.js';
import type {RealtimePresenceMember} from '../protocol.js';

const RealtimeContext = createContext<RealtimeClient | null>(null);

/**
 * Makes a client available to the hooks below. The provider doesn't create or
 * close the client; the app owns its lifetime.
 */
export function RealtimeProvider(props: {
  client: RealtimeClient;
  children?: ReactNode;
}): ReactElement {
  return createElement(
    RealtimeContext.Provider,
    {value: props.client},
    props.children,
  );
}

export function useRealtimeClient(): RealtimeClient {
  const client = useContext(RealtimeContext);
  if (!client) {
    throw new Error('useRealtimeClient needs a <RealtimeProvider>');
  }
  return client;
}

/** The connection status; re-renders when it changes. */
export function useRealtimeStatus(): RealtimeStatus {
  const client = useRealtimeClient();
  return useSyncExternalStore(
    onChange => client.onStatus(onChange),
    () => client.status,
    () => 'idle',
  );
}

interface RoomEntry {
  room: RealtimeRoom<never>;
  count: number;
}

/** One room per (client, name), shared by every hook that asks for it. */
const registries = new WeakMap<RealtimeClient, Map<string, RoomEntry>>();

function acquireRoom(
  client: RealtimeClient,
  name: string,
  events: RealtimeEventMap | undefined,
): RoomEntry {
  let rooms = registries.get(client);
  if (!rooms) {
    rooms = new Map();
    registries.set(client, rooms);
  }

  let entry = rooms.get(name);
  // A room that was left (kick, client closed) can't be reused.
  if (!entry || entry.room.state === 'left') {
    entry = {room: client.room(name, {events}) as never, count: 0};
    rooms.set(name, entry);
  }

  entry.count++;
  return entry;
}

function releaseRoom(client: RealtimeClient, name: string, entry: RoomEntry) {
  entry.count--;
  if (entry.count > 0) return;
  // Wait a tick: a StrictMode remount or a re-render that swaps components
  // re-acquires synchronously, and shouldn't cost a leave and a rejoin.
  void Promise.resolve().then(() => {
    if (entry.count > 0) return;
    const rooms = registries.get(client);
    if (rooms?.get(name) === entry) rooms.delete(name);
    void entry.room.leave();
  });
}

/**
 * Joins a room while the component is mounted and leaves when the last
 * component using it unmounts. Returns null on the server, on the first render
 * and while `name` is null; pass null to wait for an ID.
 *
 * `options.events` types the room's events; the first component to join a name
 * decides them.
 */
export function useRealtimeRoom<M extends RealtimeEventMap = RealtimeEventMap>(
  name: string | null,
  options: {events?: M} = {},
): RealtimeRoom<M> | null {
  const client = useRealtimeClient();
  const [room, setRoom] = useState<RealtimeRoom<M> | null>(null);
  const events = useRef(options.events);
  events.current = options.events;

  useEffect(() => {
    if (name === null) {
      setRoom(null);
      return;
    }

    const entry = acquireRoom(client, name, events.current);
    setRoom(entry.room as unknown as RealtimeRoom<M>);
    return () => releaseRoom(client, name, entry);
  }, [client, name]);

  return name === null ? null : room;
}

/** `joining` until confirmed and while reconnecting, `joined`, or `left`. */
export function useRealtimeRoomState(
  room: RealtimeRoom<never> | RealtimeRoom | null,
): 'joining' | 'joined' | 'left' {
  const client = useRealtimeClient();
  return useSyncExternalStore(
    onChange => {
      if (!room) return () => {};
      const offs = [
        room.onJoined(onChange),
        room.onLeft(onChange),
        client.onStatus(onChange),
      ];
      return () => offs.forEach(off => off());
    },
    () => room?.state ?? 'joining',
    () => 'joining',
  );
}

/**
 * Handles one typed event for as long as the component is mounted. The latest
 * `handler` always runs, so it can close over props and state without
 * resubscribing.
 */
export function useRealtimeEvent<
  M extends RealtimeEventMap,
  K extends RealtimeEventName<M>,
>(
  room: RealtimeRoom<M> | null,
  event: K,
  handler: (
    data: RealtimeEventData<M, K>,
    message: RealtimeMessage<RealtimeEventData<M, K>>,
  ) => void,
) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!room) return;
    return room.on(event, (data, message) => latest.current(data, message));
  }, [room, event]);
}

/** Handles every message in the room, whatever the event. */
export function useRealtimeMessages(
  room: RealtimeRoom<never> | RealtimeRoom | null,
  handler: (message: RealtimeMessage) => void,
) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!room) return;
    return (room as RealtimeRoom).onMessage(message => latest.current(message));
  }, [room]);
}

/**
 * Runs when live messages may have been missed (reconnect that couldn't be
 * resumed, epoch change, ...). Refetch your snapshot here.
 */
export function useRealtimeResync(
  room: RealtimeRoom<never> | RealtimeRoom | null,
  handler: (event: RealtimeResyncEvent) => void,
) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!room) return;
    return room.onResync(event => latest.current(event));
  }, [room]);
}

/** Runs when the server removes this membership (kick, revocation). */
export function useRealtimeLeft(
  room: RealtimeRoom<never> | RealtimeRoom | null,
  handler: (event: RealtimeLeftEvent) => void,
) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!room) return;
    return room.onLeft(event => latest.current(event));
  }, [room]);
}

const kNoMembers: RealtimePresenceMember[] = [];

/**
 * Who is in the room, one entry per user, sorted by `sub`. Empty when
 * presence isn't enabled for the room and token.
 */
export function usePresence(
  room: RealtimeRoom<never> | RealtimeRoom | null,
): RealtimePresenceMember[] {
  return useSyncExternalStore(
    onChange => (room ? room.onPresence(onChange) : () => {}),
    () => room?.presence ?? kNoMembers,
    () => kNoMembers,
  );
}

/**
 * Announces this connection's presence state while mounted, replacing it when
 * `state` changes by value. Failures (rate limits, rejected state) go to
 * `onError`.
 */
export function usePresenceState(
  room: RealtimeRoom<never> | RealtimeRoom | null,
  state: Record<string, unknown> | null,
  onError?: (error: unknown) => void,
) {
  const key = state === null ? null : JSON.stringify(state);
  const report = useRef(onError);
  report.current = onError;
  useEffect(() => {
    if (!room || key === null) return;
    (room as RealtimeRoom)
      .setPresence(JSON.parse(key) as Record<string, unknown>)
      .catch(error => report.current?.(error));
  }, [room, key]);
}
