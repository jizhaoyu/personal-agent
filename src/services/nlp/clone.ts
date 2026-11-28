/** JSON-normalized deep clone (omits undefined optional keys consistently across platforms). */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Escape regex metacharacters in dynamic entity/title strings. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Insert/update a bounded LRU-like Map entry, evicting oldest entries once maxSize is reached. */
export function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, maxSize = 200): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}
