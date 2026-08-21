import { Injectable } from '@angular/core';

export interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl?: number;
}

@Injectable({
  providedIn: 'root'
})
export class OfflineCacheService {
  private readonly prefix = 'app_cache_';
  private readonly defaultTTL = 24 * 60 * 60 * 1000;
  private readonly maxStorageBytes = 1_500_000;
  private readonly dbName = 'catour-admin-cache';
  private readonly storeName = 'cache';

  private async withDb<T>(callback: (db: IDBDatabase) => Promise<T>): Promise<T | null> {
    if (!('indexedDB' in window)) {
      return null;
    }

    return new Promise<T | null>((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 1);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName);
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        callback(db)
          .then((result) => {
            db.close();
            resolve(result);
          })
          .catch((error) => {
            db.close();
            reject(error);
          });
      };

      request.onerror = () => reject(request.error ?? new Error('IndexedDB unavailable'));
    });
  }

  private getCacheKey(key: string): string {
    return `${this.prefix}${key}`;
  }

  private getPayloadSize(value: unknown): number {
    try {
      return new Blob([JSON.stringify(value)]).size;
    } catch {
      return 0;
    }
  }

  async setCache<T>(key: string, data: T, ttl?: number): Promise<void> {
    try {
      const entry: CacheEntry<T> = {
        data,
        timestamp: Date.now(),
        ttl: ttl ?? this.defaultTTL,
      };

      const cacheKey = this.getCacheKey(key);
      const payloadSize = this.getPayloadSize(entry);

      if (payloadSize > this.maxStorageBytes) {
        console.warn(`Cache entry ${key} exceeds storage limit; skipping cache write.`);
        return;
      }

      const dbResult = await this.withDb(async (db) => {
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(this.storeName, 'readwrite');
          const store = tx.objectStore(this.storeName);
          const request = store.put(entry, cacheKey);

          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error ?? new Error('IndexedDB write failed'));
        });
      });

      if (dbResult === null) {
        localStorage.setItem(cacheKey, JSON.stringify(entry));
      }

      this.trimLocalStorage();
      console.log(`Cache set: ${key}`);
    } catch (error) {
      console.error(`Failed to set cache for ${key}:`, error);
    }
  }

  async getCache<T>(key: string): Promise<T | null> {
    try {
      const cacheKey = this.getCacheKey(key);

      const dbResult = await this.withDb(async (db) => {
        return new Promise<CacheEntry<T> | null>((resolve, reject) => {
          const tx = db.transaction(this.storeName, 'readonly');
          const store = tx.objectStore(this.storeName);
          const request = store.get(cacheKey);

          request.onsuccess = () => {
            const entry = request.result as CacheEntry<T> | undefined;
            if (!entry) {
              resolve(null);
              return;
            }

            const age = Date.now() - entry.timestamp;
            if (entry.ttl && age > entry.ttl) {
              this.clearCache(key).catch(() => undefined);
              resolve(null);
              return;
            }

            resolve(entry);
          };

          request.onerror = () => reject(request.error ?? new Error('IndexedDB read failed'));
        });
      });

      if (dbResult) {
        console.log(`Cache hit: ${key}`);
        return (dbResult as CacheEntry<T>).data;
      }

      const cached = localStorage.getItem(cacheKey);
      if (!cached) {
        return null;
      }

      const entry: CacheEntry<T> = JSON.parse(cached);
      const age = Date.now() - entry.timestamp;
      if (entry.ttl && age > entry.ttl) {
        localStorage.removeItem(cacheKey);
        return null;
      }

      console.log(`Cache hit: ${key}`);
      return entry.data;
    } catch (error) {
      console.error(`Failed to get cache for ${key}:`, error);
      return null;
    }
  }

  async clearCache(key: string): Promise<void> {
    try {
      const cacheKey = this.getCacheKey(key);

      const dbResult = await this.withDb(async (db) => {
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(this.storeName, 'readwrite');
          const store = tx.objectStore(this.storeName);
          const request = store.delete(cacheKey);

          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error ?? new Error('IndexedDB delete failed'));
        });
      });

      if (dbResult === null) {
        localStorage.removeItem(cacheKey);
      }

      console.log(`Cache cleared: ${key}`);
    } catch (error) {
      console.error(`Failed to clear cache for ${key}:`, error);
    }
  }

  async clearAllCache(): Promise<void> {
    try {
      const dbResult = await this.withDb(async (db) => {
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(this.storeName, 'readwrite');
          const store = tx.objectStore(this.storeName);
          const request = store.clear();

          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error ?? new Error('IndexedDB clear failed'));
        });
      });

      if (dbResult === null) {
        Object.keys(localStorage)
          .filter((key) => key.startsWith(this.prefix))
          .forEach((key) => localStorage.removeItem(key));
      }

      console.log('All cache cleared');
    } catch (error) {
      console.error('Failed to clear all cache:', error);
    }
  }

  async hasCacheKey(key: string): Promise<boolean> {
    const cached = await this.getCache(key);
    return cached !== null;
  }

  async getCacheWithMetadata<T>(key: string): Promise<CacheEntry<T> | null> {
    try {
      const cacheKey = this.getCacheKey(key);

      const dbResult = await this.withDb(async (db) => {
        return new Promise<CacheEntry<T> | null>((resolve, reject) => {
          const tx = db.transaction(this.storeName, 'readonly');
          const store = tx.objectStore(this.storeName);
          const request = store.get(cacheKey);

          request.onsuccess = () => {
            const entry = request.result as CacheEntry<T> | undefined;
            if (!entry) {
              resolve(null);
              return;
            }

            const age = Date.now() - entry.timestamp;
            if (entry.ttl && age > entry.ttl) {
              this.clearCache(key).catch(() => undefined);
              resolve(null);
              return;
            }

            resolve(entry);
          };

          request.onerror = () => reject(request.error ?? new Error('IndexedDB metadata read failed'));
        });
      });

      if (dbResult) {
        return dbResult;
      }

      const cached = localStorage.getItem(cacheKey);
      if (!cached) {
        return null;
      }

      const entry: CacheEntry<T> = JSON.parse(cached);
      const age = Date.now() - entry.timestamp;
      if (entry.ttl && age > entry.ttl) {
        localStorage.removeItem(cacheKey);
        return null;
      }

      return entry;
    } catch (error) {
      console.error(`Failed to get cache metadata for ${key}:`, error);
      return null;
    }
  }

  private trimLocalStorage(): void {
    if (!('localStorage' in window)) return;

    const keys = Object.keys(localStorage).filter((key) => key.startsWith(this.prefix));
    let total = 0;

    for (const key of keys) {
      const value = localStorage.getItem(key);
      total += value ? value.length : 0;
    }

    if (total <= this.maxStorageBytes) {
      return;
    }

    const sortedKeys = [...keys].sort((a, b) => {
      const aValue = Number(localStorage.getItem(a)?.split('"timestamp":')[1]?.split(',')[0] ?? 0);
      const bValue = Number(localStorage.getItem(b)?.split('"timestamp":')[1]?.split(',')[0] ?? 0);
      return aValue - bValue;
    });

    while (total > this.maxStorageBytes && sortedKeys.length) {
      const expiredKey = sortedKeys.shift();
      if (expiredKey) {
        const value = localStorage.getItem(expiredKey) ?? '';
        total -= value.length;
        localStorage.removeItem(expiredKey);
      }
    }
  }
}

