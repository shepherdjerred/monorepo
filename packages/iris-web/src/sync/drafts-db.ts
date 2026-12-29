import { z } from "zod";

const DB_NAME = "iris-drafts-v1";
const STORE_NAME = "drafts";
const CHANNEL_NAME = "iris-drafts-sync";

const DraftMessageSchema = z.object({
  sessionId: z.string(),
  text: z.string(),
});

const memoryFallback = new Map<string, string>();
const listeners = new Set<(sessionId: string, text: string) => void>();

let broadcastChannel: BroadcastChannel | null = null;

function normalizeDraftText(text: string): string {
  return text.trim() === "" ? "" : text;
}

function notifyListeners(sessionId: string, text: string): void {
  for (const listener of listeners) {
    listener(sessionId, text);
  }
}

function ensureChannel(): BroadcastChannel | null {
  if (broadcastChannel !== null) return broadcastChannel;
  if (typeof BroadcastChannel === "undefined") return null;
  broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
  broadcastChannel.addEventListener(
    "message",
    (event: MessageEvent<unknown>) => {
      const parsed = DraftMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const normalized = normalizeDraftText(parsed.data.text);
      if (normalized === "") {
        memoryFallback.delete(parsed.data.sessionId);
      } else {
        memoryFallback.set(parsed.data.sessionId, normalized);
      }
      notifyListeners(parsed.data.sessionId, normalized);
    },
  );
  return broadcastChannel;
}

function openDraftsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.addEventListener("upgradeneeded", () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      });
      req.addEventListener("success", () => {
        resolve(req.result);
      });
      req.addEventListener("error", () => {
        resolve(null);
      });
    } catch {
      resolve(null);
    }
  });
}

export async function loadDraft(sessionId: string): Promise<string> {
  const db = await openDraftsDb();
  if (db === null) return memoryFallback.get(sessionId) ?? "";
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(sessionId);
    req.addEventListener("success", () => {
      resolve(
        typeof req.result === "string" ? normalizeDraftText(req.result) : "",
      );
    });
    req.addEventListener("error", () => {
      resolve(memoryFallback.get(sessionId) ?? "");
    });
  });
}

export async function saveDraft(
  sessionId: string,
  text: string,
): Promise<void> {
  const normalized = normalizeDraftText(text);
  if (normalized === "") {
    memoryFallback.delete(sessionId);
  } else {
    memoryFallback.set(sessionId, normalized);
  }
  notifyListeners(sessionId, normalized);
  ensureChannel()?.postMessage({ sessionId, text: normalized });
  const db = await openDraftsDb();
  if (db === null) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    if (normalized === "") {
      store.delete(sessionId);
    } else {
      store.put(normalized, sessionId);
    }
    tx.addEventListener("complete", () => {
      resolve();
    });
    tx.addEventListener("error", () => {
      resolve();
    });
    tx.addEventListener("abort", () => {
      resolve();
    });
  });
}

export async function listDraftSessionIds(): Promise<Set<string>> {
  const db = await openDraftsDb();
  if (db === null) {
    return new Set(
      [...memoryFallback.entries()]
        .filter(([, text]) => text.trim() !== "")
        .map(([id]) => id),
    );
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const keysReq = store.getAllKeys();
    const valuesReq = store.getAll();
    tx.addEventListener("complete", () => {
      const ids = new Set<string>();
      const keys = keysReq.result;
      const values = valuesReq.result;
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        const value: unknown = values[i];
        if (
          typeof key === "string" &&
          typeof value === "string" &&
          value.trim() !== ""
        ) {
          ids.add(key);
        }
      }
      resolve(ids);
    });
    tx.addEventListener("error", () => {
      resolve(new Set());
    });
    tx.addEventListener("abort", () => {
      resolve(new Set());
    });
  });
}

export function subscribeDraftChanges(
  listener: (sessionId: string, text: string) => void,
): () => void {
  ensureChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
