// IndexedDB key/value store for binary data (song, media files, live-photo videos, thumbnails).
// localStorage only holds the small JSON project state (see state.js).

const DB_NAME = 'compilation_maker';
const STORE = 'blobs';
let dbp;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

function tx(mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const res = fn(store);
    t.oncomplete = () => resolve(res && 'result' in res ? res.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const dbPut = (key, val) => tx('readwrite', (s) => { s.put(val, key); });
export const dbGet = (key) => tx('readonly', (s) => s.get(key));
export const dbDel = (key) => tx('readwrite', (s) => { s.delete(key); });
export const dbKeys = () => tx('readonly', (s) => s.getAllKeys());
export const dbClear = () => tx('readwrite', (s) => { s.clear(); });

// Keys
export const K = {
  song: 'song',
  file: (id) => 'file:' + id,
  live: (id) => 'live:' + id,
  thumb: (id) => 'thumb:' + id,
};
