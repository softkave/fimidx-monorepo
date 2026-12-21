/**
 * Anything with `parse`, such as a zod schema. Kept structural so the SDK
 * doesn't depend on a validation library.
 */
export interface RealtimeEventSchema<T> {
  parse(data: unknown): T;
}

export type RealtimeEventMap = Record<string, RealtimeEventSchema<unknown>>;

export type RealtimeEventName<M extends RealtimeEventMap> = keyof M & string;

export type RealtimeEventData<M extends RealtimeEventMap, K extends keyof M> =
  M[K] extends RealtimeEventSchema<infer T> ? T : never;

/**
 * Declares a room's events once for server and client, so publishes and
 * handlers are type-checked end to end:
 *
 * ```ts
 * export const pageEvents = defineRealtimeEvents({
 *   'page.updated': z.object({revision: z.number()}),
 * });
 * ```
 */
export function defineRealtimeEvents<M extends RealtimeEventMap>(events: M): M {
  return events;
}
