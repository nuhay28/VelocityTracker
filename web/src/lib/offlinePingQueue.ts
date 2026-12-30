export interface QueuedDriverPing {
  id?: number;
  trip_id: string;
  busId?: string;
  bus_number: string;
  plate_number: string;
  lat: number;
  lon: number;
  speed_kmh: number;
  heading: number;
  accuracy_m: number;
  crowd_level?: 'low' | 'medium' | 'full';
  battery_pct?: number;
  recorded_at: string;
}

export interface PingStorageBackend {
  add(ping: QueuedDriverPing): Promise<number>;
  peekBatch(limit: number): Promise<Array<QueuedDriverPing & { id: number }>>;
  deleteIds(ids: number[]): Promise<void>;
  count(): Promise<number>;
  trimOldest(maxItems: number): Promise<void>;
}

/**
 * In-memory backend for Node.js unit tests and SSR environments.
 */
export class MemoryPingBackend implements PingStorageBackend {
  private seq = 1;
  private items: Array<QueuedDriverPing & { id: number }> = [];

  async add(ping: QueuedDriverPing): Promise<number> {
    const id = this.seq++;
    this.items.push({ ...ping, id });
    return id;
  }

  async peekBatch(limit: number): Promise<Array<QueuedDriverPing & { id: number }>> {
    return this.items.slice(0, limit).map((x) => ({ ...x }));
  }

  async deleteIds(ids: number[]): Promise<void> {
    const idSet = new Set(ids);
    this.items = this.items.filter((x) => !idSet.has(x.id));
  }

  async count(): Promise<number> {
    return this.items.length;
  }

  async trimOldest(maxItems: number): Promise<void> {
    if (this.items.length > maxItems) {
      this.items.splice(0, this.items.length - maxItems);
    }
  }
}

/**
 * Browser IndexedDB durable storage backend (survives page reloads & cellular dropouts).
 */
export class IndexedDbPingBackend implements PingStorageBackend {
  private readonly dbName: string;
  private readonly storeName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName = 'addis_transit_driver_db', storeName = 'gps_pings') {
    this.dbName = dbName;
    this.storeName = storeName;
  }

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName, { keyPath: 'id', autoIncrement: true });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbPromise;
  }

  async add(ping: QueuedDriverPing): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      const { id: _ignored, ...clean } = ping;
      const req = tx.objectStore(this.storeName).add(clean);
      req.onsuccess = () => resolve(Number(req.result));
      req.onerror = () => reject(req.error);
    });
  }

  async peekBatch(limit: number): Promise<Array<QueuedDriverPing & { id: number }>> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readonly');
      const results: Array<QueuedDriverPing & { id: number }> = [];
      const cursorReq = tx.objectStore(this.storeName).openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || results.length >= limit) {
          resolve(results);
          return;
        }
        results.push(cursor.value as QueuedDriverPing & { id: number });
        cursor.continue();
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
  }

  async deleteIds(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      const store = tx.objectStore(this.storeName);
      for (const id of ids) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async count(): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readonly');
      const req = tx.objectStore(this.storeName).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async trimOldest(maxItems: number): Promise<void> {
    const total = await this.count();
    if (total <= maxItems) return;
    const excess = await this.peekBatch(total - maxItems);
    await this.deleteIds(excess.map((x) => x.id));
  }
}

export interface OfflineQueueOptions {
  batchSize?: number;
  maxBufferedPings?: number;
  backend?: PingStorageBackend;
  isOnline?: () => boolean;
  sendBatch: (pings: QueuedDriverPing[]) => Promise<void>;
  onQueueCountChange?: (count: number) => void;
}

export class OfflinePingQueue {
  private readonly backend: PingStorageBackend;
  private readonly batchSize: number;
  private readonly maxBufferedPings: number;
  private readonly isOnline: () => boolean;
  private readonly sendBatch: (pings: QueuedDriverPing[]) => Promise<void>;
  private readonly onQueueCountChange?: (count: number) => void;
  private isFlushing = false;

  constructor(options: OfflineQueueOptions) {
    this.backend =
      options.backend ??
      (typeof indexedDB !== 'undefined' ? new IndexedDbPingBackend() : new MemoryPingBackend());
    this.batchSize = options.batchSize ?? 25;
    this.maxBufferedPings = options.maxBufferedPings ?? 2000;
    this.isOnline =
      options.isOnline ?? (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    this.sendBatch = options.sendBatch;
    this.onQueueCountChange = options.onQueueCountChange;
  }

  /**
   * Guarantees chronological FIFO ordering by flushing queued backlog ahead of new pings.
   */
  public async enqueueAndSync(
    ping: QueuedDriverPing,
  ): Promise<{ sent: boolean; queuedCount: number }> {
    const pendingCount = await this.backend.count();

    if (this.isOnline() && pendingCount === 0 && !this.isFlushing) {
      try {
        const { id: _ignored, ...cleanPing } = ping;
        await this.sendBatch([cleanPing]);
        this.onQueueCountChange?.(0);
        return { sent: true, queuedCount: 0 };
      } catch {
        // Network request failed -> fall through to durable IndexedDB buffer
      }
    }

    await this.backend.add(ping);
    await this.backend.trimOldest(this.maxBufferedPings);
    let remaining = await this.backend.count();
    this.onQueueCountChange?.(remaining);

    if (this.isOnline()) {
      await this.flush();
      remaining = await this.backend.count();
    }

    return { sent: remaining === 0, queuedCount: remaining };
  }

  /**
   * Single-flight chronological batch flush. Never deletes pings until server ACK succeeds.
   */
  public async flush(): Promise<{ flushedCount: number; remainingCount: number }> {
    if (this.isFlushing || !this.isOnline()) {
      return { flushedCount: 0, remainingCount: await this.backend.count() };
    }

    this.isFlushing = true;
    let flushedCount = 0;

    try {
      while (this.isOnline()) {
        const batch = await this.backend.peekBatch(this.batchSize);
        if (batch.length === 0) break;

        try {
          const ids = batch.map((item) => item.id);
          const wirePings: QueuedDriverPing[] = batch.map(({ id: _ignored, ...rest }) => rest);
          await this.sendBatch(wirePings);
          await this.backend.deleteIds(ids);
          flushedCount += batch.length;
        } catch {
          break;
        }
      }
    } finally {
      this.isFlushing = false;
      const remaining = await this.backend.count();
      this.onQueueCountChange?.(remaining);
    }

    return { flushedCount, remainingCount: await this.backend.count() };
  }

  public async getQueuedCount(): Promise<number> {
    return this.backend.count();
  }
}
