import { createHash } from "node:crypto";

// Keys include the authenticated principal, mailbox generation and content. Look
// up only after reading the current authorized original. Never cache permissions.
export function mailCacheKey(userId: string, reference: unknown, content: unknown) {
  return createHash("sha256").update(JSON.stringify([userId, reference, content])).digest("hex");
}

export function mailResultCache<T>(capacity = 96, ttl = 20 * 60_000) {
  const entries = new Map<string, { until: number; value: T }>();
  return {
    get(key: string) {
      const item = entries.get(key);
      if (item && item.until > Date.now()) return item.value;
      entries.delete(key);
    },
    set(key: string, value: T) {
      if (entries.size >= capacity) entries.delete(entries.keys().next().value!);
      const item = { until: Date.now() + ttl, value };
      entries.set(key, item);
      setTimeout(() => {
        if (entries.get(key) === item) entries.delete(key);
      }, ttl).unref();
    },
  };
}
