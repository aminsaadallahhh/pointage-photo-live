// Offline punch queue (IndexedDB). A punch taken without network is stored with
// the device time and its photo, then sent in order when the network is back.
// The server accepts it only within the policy's offline age limit and flags it
// "offline" for review. A punch the server refuses is kept and shown, never dropped silently.
import type { EventType } from "./types";

export interface QueuedPunch {
  id: string;               // also the idempotency key sent to the server
  user_id: string;
  event_type: EventType;
  site_id: string | null;
  device_time: string;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  photo: Blob | null;
  attempts: number;
  error: string | null;     // last refusal from the server, if any
}

const DB_NAME = "pointage-offline", STORE = "queue";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: "id" }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode); const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(r ? (r as IDBRequest<T>).result : undefined); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export async function enqueue(p: Omit<QueuedPunch, "attempts" | "error">): Promise<void> {
  await tx("readwrite", s => s.put({ ...p, attempts: 0, error: null }));
}
export async function listQueue(userId?: string): Promise<QueuedPunch[]> {
  const all = (await tx<QueuedPunch[]>("readonly", s => s.getAll())) ?? [];
  return all.filter(p => !userId || p.user_id === userId).sort((a, b) => a.device_time.localeCompare(b.device_time));
}
export async function removeQueued(id: string): Promise<void> { await tx("readwrite", s => s.delete(id)); }
async function saveQueued(p: QueuedPunch): Promise<void> { await tx("readwrite", s => s.put(p)); }

export type Sender = (p: QueuedPunch) => Promise<void>;
export interface SyncResult { sent: number; failed: number; pending: number; offline: boolean }

/**
 * Sends queued punches oldest first. Stops at the first network failure (order matters
 * for the sequence rules). A refused punch stops the sync too: later punches would be
 * refused anyway until the employee or a manager deals with it.
 */
export async function syncQueue(userId: string, send: Sender, isNetworkError: (e: unknown) => boolean): Promise<SyncResult> {
  const items = await listQueue(userId);
  let sent = 0;
  for (const p of items) {
    try {
      await send(p);
      await removeQueued(p.id);
      sent++;
    } catch (e) {
      if (isNetworkError(e)) return { sent, failed: 0, pending: items.length - sent, offline: true };
      await saveQueued({ ...p, attempts: p.attempts + 1, error: String((e as Error)?.message ?? e) });
      return { sent, failed: 1, pending: items.length - sent, offline: false };
    }
  }
  return { sent, failed: 0, pending: 0, offline: false };
}
