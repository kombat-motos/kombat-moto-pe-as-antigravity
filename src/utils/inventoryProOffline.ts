const DB_NAME = 'kombat_inventario_pro_db';
const DB_VERSION = 1;
const STORE_PRODUCTS = 'products_cache';
const STORE_PENDING = 'pending_counts';

export interface OfflineCountOp {
  operation_id: string;
  session_id: number;
  product_id: number;
  product_name?: string;
  variant_id?: number | null;
  counted_qty: number;
  location_found?: string;
  recount_round?: number;
  notes?: string;
  counted_at: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponível neste ambiente.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PRODUCTS)) {
        db.createObjectStore(STORE_PRODUCTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_PENDING)) {
        db.createObjectStore(STORE_PENDING, { keyPath: 'operation_id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheProductsOffline(products: any[]): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_PRODUCTS, 'readwrite');
    const store = tx.objectStore(STORE_PRODUCTS);
    store.clear();
    for (const p of products || []) {
      if (p && p.id != null) store.put(p);
    }
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch {}
}

export async function getCachedProductsOffline(): Promise<any[]> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_PRODUCTS, 'readonly');
    const store = tx.objectStore(STORE_PRODUCTS);
    return await new Promise<any[]>((res, rej) => {
      const req = store.getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  } catch {
    return [];
  }
}

export async function enqueueOfflineCount(op: OfflineCountOp): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_PENDING, 'readwrite');
  tx.objectStore(STORE_PENDING).put(op);
  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

export async function getPendingOfflineCounts(): Promise<OfflineCountOp[]> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_PENDING, 'readonly');
    return await new Promise<OfflineCountOp[]>((res, rej) => {
      const req = tx.objectStore(STORE_PENDING).getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  } catch {
    return [];
  }
}

export async function removeSyncedOfflineCounts(operationIds: string[]): Promise<void> {
  if (!operationIds.length) return;
  const db = await openDb();
  const tx = db.transaction(STORE_PENDING, 'readwrite');
  const store = tx.objectStore(STORE_PENDING);
  for (const id of operationIds) {
    store.delete(id);
  }
  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
