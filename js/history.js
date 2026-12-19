// The last firmware flashed, kept in this browser (IndexedDB) to flash it again with one tap.
const DB = 'esp-web-flasher';
const STORE = 'firmware';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function saveLast(files, chipName) {
  const record = { at: Date.now(), chip: chipName ?? null, files: files.map((f) => ({ name: f.name, offset: f.offset, data: f.data })) };
  try { await run('readwrite', (s) => s.put(record, 'last')); return true; } catch { return false; }
}

export async function loadLast() {
  try { return (await run('readonly', (s) => s.get('last'))) ?? null; } catch { return null; }
}

// Latest configuration (NVS) copy taken before a flash.
export async function saveNvs(record) {
  try { await run('readwrite', (s) => s.put({ ...record, at: Date.now() }, 'nvs')); return true; } catch { return false; }
}
export async function loadNvs() {
  try { return (await run('readonly', (s) => s.get('nvs'))) ?? null; } catch { return null; }
}

export async function clearLast() {
  try { await run('readwrite', (s) => s.delete('last')); } catch { /* ignore */ }
}
