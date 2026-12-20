import { useEffect, useState } from "react";
import { newVersionId } from "./versions";
import type { LiveRecord } from "./liveTypes";
import type { SharedState } from "./v2types";

export type TableSnapshot = { rows: Record<string, unknown[]>; seq: number };
type Preview = { tables?: TableSnapshot; records?: LiveRecord[]; state?: SharedState };
type Entry = Preview & { generation: string };
type Key = [string, string, number | string];
const MAX_BYTES = 3 * 1024 * 1024;

let database: Promise<IDBDatabase> | undefined;
async function transaction<T>(action: (store: IDBObjectStore) => () => T) {
  try {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("untl-preview", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("drafts");
      open.onsuccess = () => resolve(open.result);
      open.onerror = open.onblocked = () => reject();
    });
    const db = await database;
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("drafts", "readwrite");
      const result = action(tx.objectStore("drafts"));
      tx.oncomplete = () => resolve(result());
      tx.onabort = () => reject();
    });
  } catch {
    // Private mode, denied storage or quota. Keep the frame usable in memory.
    return undefined;
  }
}

function openPreview(key: Key) {
  return transaction(store => {
    const read = store.get(key);
    let entry: Entry;
    read.onsuccess = () => {
      entry = read.result ?? { generation: newVersionId() };
      if (!read.result) store.put(entry, key);
    };
    return () => entry;
  });
}

// A late reply from a closed frame (even in another tab) cannot resurrect
// data after a reset, publish, discard or sign-out. Merge only the changed
// collection so a table call cannot overwrite a concurrent record save.
function write(key: Key, generation: string, patch: Preview) {
  return transaction(store => {
    const read = store.get(key);
    let saved = false;
    read.onsuccess = () => {
      if (read.result?.generation !== generation) return;
      const next = { ...read.result, ...patch };
      try {
        if (new TextEncoder().encode(JSON.stringify(next)).length > MAX_BYTES) return;
        store.put(next, key);
        saved = true;
      } catch {
        // The sandbox can supply data that cannot be cloned.
      }
    };
    return () => saved;
  });
}

export function clearAllPreviews() {
  return transaction(store => {
    store.clear();
    return () => true;
  });
}

export function clearPreview(workspace: number | string | undefined, project: string) {
  if (workspace == null) return;
  const prefix = [String(workspace), project];
  return transaction(store => {
    store.delete(IDBKeyRange.bound(prefix, [...prefix, []]));
    return () => true;
  });
}

export function useDraftPreview(workspace: number | string | undefined, project: string | null,
  version: number | string | undefined, frame: number) {
  const key = workspace != null && project && version != null
    ? JSON.stringify([String(workspace), project, version]) : "";
  const stamp = key + ":" + frame;
  const [loaded, setLoaded] = useState<{ stamp: string; entry?: Entry; available: boolean }>();
  useEffect(() => {
    if (!key) return;
    let active = true;
    void openPreview(JSON.parse(key)).then(entry => {
      if (active) setLoaded({ stamp, entry, available: !!entry });
    });
    return () => { active = false; };
  }, [key, stamp]);

  const current = loaded?.stamp === stamp ? loaded : undefined;
  const entry = current?.entry;
  const save = entry ? async (patch: Preview) => {
    const ok = await write(JSON.parse(key), entry.generation, patch);
    setLoaded(old => {
      if (old?.stamp !== stamp || old.entry?.generation !== entry.generation) return old;
      if (!ok) return { ...old, available: false };
      return { ...old, entry: { ...old.entry, ...patch } };
    });
  } : undefined;

  return {
    ready: !key || !!current,
    available: !!current?.available,
    key: stamp,
    entry,
    save,
    saveTables: save ? async (bytes: string) => {
      try {
        if (bytes.length > MAX_BYTES) throw Error();
        const tables: TableSnapshot = JSON.parse(bytes);
        if (!Number.isSafeInteger(tables.seq) || tables.seq < 0 || !tables.rows ||
            Array.isArray(tables.rows) || typeof tables.rows !== "object" ||
            !Object.values(tables.rows).every(Array.isArray)) throw Error();
        await save({ tables });
      } catch {
        // The frame owns the data, never the storage key.
        setLoaded(old => old?.stamp === stamp ? { ...old, available: false } : old);
      }
    } : undefined,
    reset: async () => {
      if (key) await transaction(store => {
        store.delete(JSON.parse(key));
        return () => true;
      });
    },
  };
}
