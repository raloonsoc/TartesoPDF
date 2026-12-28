type CacheEntry<V> = {
  readonly value: V;
  readonly bytes: number;
};

export class ByteLruCache<K, V> {
  private readonly entries = new Map<K, CacheEntry<V>>();
  private totalBytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly measure: (value: V) => number,
    private readonly onEvict?: (key: K, value: V) => void,
  ) {
    if (!Number.isFinite(maxBytes) || maxBytes < 0) {
      throw new Error('El límite de la caché debe ser un número no negativo');
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get capacity(): number {
    return this.maxBytes;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  peek(key: K): V | undefined {
    return this.entries.get(key)?.value;
  }

  set(key: K, value: V): void {
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.entries.delete(key);
      this.totalBytes -= previous.bytes;
    }
    const bytes = Math.max(0, this.measure(value));
    if (bytes > this.maxBytes) {
      this.onEvict?.(key, value);
      this.trim();
      return;
    }
    this.entries.set(key, { value, bytes });
    this.totalBytes += bytes;
    this.trim();
  }

  delete(key: K): boolean {
    const entry = this.entries.get(key);
    if (entry === undefined) return false;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
    this.onEvict?.(key, entry.value);
    return true;
  }

  clear(): void {
    for (const [key, entry] of this.entries) {
      this.onEvict?.(key, entry.value);
    }
    this.entries.clear();
    this.totalBytes = 0;
  }

  private trim(): void {
    while (this.totalBytes > this.maxBytes) {
      const oldest = this.entries.entries().next();
      if (oldest.done === true) break;
      const [key, entry] = oldest.value;
      this.entries.delete(key);
      this.totalBytes -= entry.bytes;
      this.onEvict?.(key, entry.value);
    }
  }
}
