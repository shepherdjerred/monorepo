import {
  attachmentStorageKey,
  draftStorageKey,
  migrateWorkspaceRecordV1ToV2,
  parseStoredWorkspaceRecord,
  StoredAttachmentRowSchema,
  StoredDraftRowSchema,
  type StoredAttachmentRow,
  type StoredDraftRow,
  type WorkspaceRecord,
  type WorkspaceStorage,
} from "./workspace-storage.ts";

const DB_NAME = "facet-workspace";
const DB_VERSION = 2;
const STORE = "workspaces";
const DRAFTS_STORE = "drafts";
const ATTACHMENTS_STORE = "attachments";
const BY_WORKSPACE_INDEX = "byWorkspace";

function migrateV1Workspaces(transaction: IDBTransaction): void {
  const workspacesStore = transaction.objectStore(STORE);
  const draftsStore = transaction.objectStore(DRAFTS_STORE);
  const attachmentsStore = transaction.objectStore(ATTACHMENTS_STORE);
  const cursorRequest = workspacesStore.openCursor();
  cursorRequest.addEventListener("success", () => {
    const cursor = cursorRequest.result;
    if (cursor === null) return;
    if (typeof cursor.key === "string") {
      const migrated = migrateWorkspaceRecordV1ToV2(cursor.key, cursor.value);
      if (migrated !== null) {
        for (const draft of migrated.drafts) {
          draftsStore.put(
            draft,
            draftStorageKey(draft.workspaceKey, draft.draftKey),
          );
        }
        for (const attachment of migrated.attachments) {
          attachmentsStore.put(
            attachment,
            attachmentStorageKey(attachment.workspaceKey, attachment.commentId),
          );
        }
        if (migrated.changed) cursor.update(migrated.record);
      }
    }
    cursor.continue();
  });
}

function openDatabase(onClose?: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.addEventListener("upgradeneeded", (event) => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        const draftsStore = db.createObjectStore(DRAFTS_STORE);
        draftsStore.createIndex(BY_WORKSPACE_INDEX, "workspaceKey", {
          unique: false,
        });
      }
      if (!db.objectStoreNames.contains(ATTACHMENTS_STORE)) {
        const attachmentsStore = db.createObjectStore(ATTACHMENTS_STORE);
        attachmentsStore.createIndex(BY_WORKSPACE_INDEX, "workspaceKey", {
          unique: false,
        });
      }
      const transaction = request.transaction;
      if (
        event.oldVersion > 0 &&
        event.oldVersion < 2 &&
        transaction !== null
      ) {
        migrateV1Workspaces(transaction);
      }
    });
    request.addEventListener("success", () => {
      request.result.addEventListener("versionchange", () => {
        request.result.close();
        onClose?.();
      });
      resolve(request.result);
    });
    request.addEventListener("error", () => {
      reject(request.error ?? new Error("Facet storage is unavailable."));
    });
  });
}

function transactionDone(
  transaction: IDBTransaction,
  fallbackMessage: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => {
      resolve();
    });
    transaction.addEventListener("abort", () => {
      reject(transaction.error ?? new Error(fallbackMessage));
    });
    transaction.addEventListener("error", () => {
      reject(transaction.error ?? new Error(fallbackMessage));
    });
  });
}

function requestValue(
  request: IDBRequest<unknown>,
  fallbackMessage: string,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => {
      resolve(request.result);
    });
    request.addEventListener("error", () => {
      reject(request.error ?? new Error(fallbackMessage));
    });
  });
}

async function clearWorkspaceRows(
  database: IDBDatabase,
  storeName: string,
  workspaceKey: string,
  errorMessage: string,
): Promise<void> {
  const transaction = database.transaction(storeName, "readwrite");
  const cursorRequest = transaction
    .objectStore(storeName)
    .index(BY_WORKSPACE_INDEX)
    .openCursor(IDBKeyRange.only(workspaceKey));
  cursorRequest.addEventListener("success", () => {
    const cursor = cursorRequest.result;
    if (cursor === null) return;
    cursor.delete();
    cursor.continue();
  });
  await transactionDone(transaction, errorMessage);
}

export class IndexedWorkspaceStorage implements WorkspaceStorage {
  private database: Promise<IDBDatabase> | undefined;

  private open(): Promise<IDBDatabase> {
    this.database ??= openDatabase(() => {
      this.database = undefined;
    });
    return this.database;
  }

  async read(key: string): Promise<WorkspaceRecord | undefined> {
    const database = await this.open();
    const result = await requestValue(
      database.transaction(STORE).objectStore(STORE).get(key),
      "Facet could not load its workspace.",
    );
    return parseStoredWorkspaceRecord(result);
  }

  async update(
    keys: string[],
    transform: (records: Map<string, WorkspaceRecord>) => void,
  ): Promise<void> {
    const database = await this.open();
    const distinctKeys = [...new Set(keys)];
    if (distinctKeys.length === 0) return;
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const records = new Map<string, WorkspaceRecord>();
      let remaining = distinctKeys.length;
      transaction.addEventListener("complete", () => {
        resolve();
      });
      transaction.addEventListener("abort", () => {
        reject(
          transaction.error ??
            new Error("Facet could not save this change to your browser."),
        );
      });
      for (const key of distinctKeys) {
        const request = store.get(key);
        request.addEventListener("success", () => {
          try {
            const record = parseStoredWorkspaceRecord(request.result);
            if (record !== undefined) records.set(key, record);
            remaining -= 1;
            if (remaining > 0) return;
            transform(records);
            for (const itemKey of distinctKeys) {
              const next = records.get(itemKey);
              if (next === undefined) store.delete(itemKey);
              else store.put(next, itemKey);
            }
          } catch (error) {
            reject(
              error instanceof Error
                ? error
                : new Error(
                    "Facet could not save this change to your browser.",
                  ),
            );
            transaction.abort();
          }
        });
      }
    });
  }

  async readDraft(workspaceKey: string, draftKey: string): Promise<unknown> {
    const database = await this.open();
    const raw = await requestValue(
      database
        .transaction(DRAFTS_STORE)
        .objectStore(DRAFTS_STORE)
        .get(draftStorageKey(workspaceKey, draftKey)),
      "Facet could not load this draft.",
    );
    const parsed = StoredDraftRowSchema.safeParse(raw);
    return parsed.success ? parsed.data.value : undefined;
  }

  async writeDraft(
    workspaceKey: string,
    draftKey: string,
    value: unknown,
  ): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(DRAFTS_STORE, "readwrite");
    const row: StoredDraftRow = { workspaceKey, draftKey, value };
    transaction
      .objectStore(DRAFTS_STORE)
      .put(row, draftStorageKey(workspaceKey, draftKey));
    await transactionDone(
      transaction,
      "Facet could not save this draft to your browser.",
    );
  }

  async deleteDraft(workspaceKey: string, draftKey: string): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(DRAFTS_STORE, "readwrite");
    transaction
      .objectStore(DRAFTS_STORE)
      .delete(draftStorageKey(workspaceKey, draftKey));
    await transactionDone(
      transaction,
      "Facet could not clear this draft from your browser.",
    );
  }

  async remapDrafts(
    workspaceKey: string,
    mapping: Record<string, string>,
  ): Promise<void> {
    const pairs = Object.entries(mapping).filter(
      ([tempId, serverId]) => tempId !== serverId,
    );
    if (pairs.length === 0) return;
    const database = await this.open();
    const transaction = database.transaction(DRAFTS_STORE, "readwrite");
    const store = transaction.objectStore(DRAFTS_STORE);
    for (const [tempId, serverId] of pairs) {
      const oldKey = draftStorageKey(workspaceKey, tempId);
      const getReq = store.get(oldKey);
      getReq.addEventListener("success", () => {
        const parsed = StoredDraftRowSchema.safeParse(getReq.result);
        if (!parsed.success) return;
        const migrated: StoredDraftRow = {
          workspaceKey,
          draftKey: serverId,
          value: parsed.data.value,
        };
        store.put(migrated, draftStorageKey(workspaceKey, serverId));
        store.delete(oldKey);
      });
    }
    await transactionDone(
      transaction,
      "Facet could not update saved drafts on your browser.",
    );
  }

  async moveDrafts(
    fromWorkspaceKey: string,
    toWorkspaceKey: string,
  ): Promise<void> {
    if (fromWorkspaceKey === toWorkspaceKey) return;
    const database = await this.open();
    const transaction = database.transaction(DRAFTS_STORE, "readwrite");
    const store = transaction.objectStore(DRAFTS_STORE);
    const cursorRequest = store
      .index(BY_WORKSPACE_INDEX)
      .openCursor(IDBKeyRange.only(fromWorkspaceKey));
    cursorRequest.addEventListener("success", () => {
      const cursor = cursorRequest.result;
      if (cursor === null) return;
      const parsed = StoredDraftRowSchema.safeParse(cursor.value);
      if (parsed.success) {
        const moved: StoredDraftRow = {
          workspaceKey: toWorkspaceKey,
          draftKey: parsed.data.draftKey,
          value: parsed.data.value,
        };
        store.put(moved, draftStorageKey(toWorkspaceKey, moved.draftKey));
      }
      cursor.delete();
      cursor.continue();
    });
    await transactionDone(
      transaction,
      "Facet could not move saved drafts on your browser.",
    );
  }

  async clearWorkspaceDrafts(workspaceKey: string): Promise<void> {
    const database = await this.open();
    await clearWorkspaceRows(
      database,
      DRAFTS_STORE,
      workspaceKey,
      "Facet could not remove saved drafts from your browser.",
    );
  }

  async readAttachment(
    workspaceKey: string,
    commentId: string,
  ): Promise<string | undefined> {
    const database = await this.open();
    const raw = await requestValue(
      database
        .transaction(ATTACHMENTS_STORE)
        .objectStore(ATTACHMENTS_STORE)
        .get(attachmentStorageKey(workspaceKey, commentId)),
      "Facet could not load this attachment.",
    );
    const parsed = StoredAttachmentRowSchema.safeParse(raw);
    return parsed.success ? parsed.data.base64 : undefined;
  }

  async writeAttachment(
    workspaceKey: string,
    commentId: string,
    base64: string,
  ): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(ATTACHMENTS_STORE, "readwrite");
    const row: StoredAttachmentRow = { workspaceKey, commentId, base64 };
    transaction
      .objectStore(ATTACHMENTS_STORE)
      .put(row, attachmentStorageKey(workspaceKey, commentId));
    await transactionDone(
      transaction,
      "Facet could not save this attachment to your browser.",
    );
  }

  async deleteAttachments(
    workspaceKey: string,
    commentIds: readonly string[],
  ): Promise<void> {
    if (commentIds.length === 0) return;
    const database = await this.open();
    const transaction = database.transaction(ATTACHMENTS_STORE, "readwrite");
    const store = transaction.objectStore(ATTACHMENTS_STORE);
    for (const commentId of commentIds) {
      store.delete(attachmentStorageKey(workspaceKey, commentId));
    }
    await transactionDone(
      transaction,
      "Facet could not remove uploaded attachments from your browser.",
    );
  }

  async moveAttachments(
    fromWorkspaceKey: string,
    toWorkspaceKey: string,
  ): Promise<void> {
    if (fromWorkspaceKey === toWorkspaceKey) return;
    const database = await this.open();
    const transaction = database.transaction(ATTACHMENTS_STORE, "readwrite");
    const store = transaction.objectStore(ATTACHMENTS_STORE);
    const cursorRequest = store
      .index(BY_WORKSPACE_INDEX)
      .openCursor(IDBKeyRange.only(fromWorkspaceKey));
    cursorRequest.addEventListener("success", () => {
      const cursor = cursorRequest.result;
      if (cursor === null) return;
      const parsed = StoredAttachmentRowSchema.safeParse(cursor.value);
      if (parsed.success) {
        const moved: StoredAttachmentRow = {
          workspaceKey: toWorkspaceKey,
          commentId: parsed.data.commentId,
          base64: parsed.data.base64,
        };
        store.put(moved, attachmentStorageKey(toWorkspaceKey, moved.commentId));
      }
      cursor.delete();
      cursor.continue();
    });
    await transactionDone(
      transaction,
      "Facet could not move saved attachments on your browser.",
    );
  }

  async clearWorkspaceAttachments(workspaceKey: string): Promise<void> {
    const database = await this.open();
    await clearWorkspaceRows(
      database,
      ATTACHMENTS_STORE,
      workspaceKey,
      "Facet could not remove saved attachments from your browser.",
    );
  }
}
