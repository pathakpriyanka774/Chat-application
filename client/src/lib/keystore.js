/**
 * IndexedDB storage for this browser's unlocked private keys. They are stored as
 * non-extractable CryptoKeys: scripts on the page can use them, but can't read the raw
 * key bytes out. Logging out deletes them.
 */
const DB = "chitchat-e2ee";
const STORE = "identity";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export const loadIdentity = (userId) => tx("readonly", (s) => s.get(userId)).catch(() => null);
export const saveIdentity = (userId, record) => tx("readwrite", (s) => s.put(record, userId));
export const deleteIdentity = (userId) => tx("readwrite", (s) => s.delete(userId)).catch(() => {});
