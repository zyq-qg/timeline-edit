export type EventMap = {
  'focus-node': { nodeId: string; from?: string | null };
  'focus-axis': { axisId: string };
  [key: string]: unknown;
};

export interface EventBus<E extends Record<string, unknown> = EventMap> {
  on<K extends keyof E>(name: K, fn: (payload: E[K]) => void): () => void;
  emit<K extends keyof E>(name: K, payload: E[K]): void;
}

export function createBus<E extends Record<string, unknown> = EventMap>(): EventBus<E> {
  const listeners = new Map<keyof E, Set<(payload: never) => void>>();

  return {
    on<K extends keyof E>(name: K, fn: (payload: E[K]) => void): () => void {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      const handler = fn as unknown as (payload: never) => void;
      set.add(handler);
      return () => {
        set?.delete(handler);
      };
    },
    emit<K extends keyof E>(name: K, payload: E[K]): void {
      const set = listeners.get(name);
      if (!set) return;
      for (const fn of set) {
        try {
          (fn as unknown as (p: E[K]) => void)(payload);
        } catch (err) {
          console.error(err);
        }
      }
    },
  };
}

export const bus = createBus();
