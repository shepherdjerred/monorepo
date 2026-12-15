import type { WorkspaceRecord, WorkspaceStorage } from "./workspace-storage.ts";

export type InstrumentedWorkspaceStorage = WorkspaceStorage & {
  counts: {
    workspaceWrites: number;
    draftWrites: number;
    attachmentWrites: number;
  };
};

function bucket<T>(
  root: Map<string, Map<string, T>>,
  key: string,
): Map<string, T> {
  let map = root.get(key);
  if (map === undefined) {
    map = new Map<string, T>();
    root.set(key, map);
  }
  return map;
}

export function memoryWorkspace(): InstrumentedWorkspaceStorage {
  const records = new Map<string, WorkspaceRecord>();
  const drafts = new Map<string, Map<string, unknown>>();
  const attachments = new Map<string, Map<string, string>>();
  const counts = { workspaceWrites: 0, draftWrites: 0, attachmentWrites: 0 };
  return {
    counts,
    read: (key) => Promise.resolve(structuredClone(records.get(key))),
    update: (keys, transform) => {
      counts.workspaceWrites += 1;
      const staged = new Map<string, WorkspaceRecord>();
      for (const key of keys) {
        const record = records.get(key);
        if (record !== undefined) staged.set(key, structuredClone(record));
      }
      transform(staged);
      for (const key of keys) {
        const record = staged.get(key);
        if (record === undefined) records.delete(key);
        else records.set(key, structuredClone(record));
      }
      return Promise.resolve();
    },
    readDraft: (workspaceKey, draftKey) =>
      Promise.resolve(structuredClone(drafts.get(workspaceKey)?.get(draftKey))),
    writeDraft: (workspaceKey, draftKey, value) => {
      counts.draftWrites += 1;
      bucket(drafts, workspaceKey).set(draftKey, structuredClone(value));
      return Promise.resolve();
    },
    deleteDraft: (workspaceKey, draftKey) => {
      drafts.get(workspaceKey)?.delete(draftKey);
      return Promise.resolve();
    },
    remapDrafts: (workspaceKey, mapping) => {
      const map = drafts.get(workspaceKey);
      if (map === undefined) return Promise.resolve();
      for (const [tempId, serverId] of Object.entries(mapping)) {
        if (tempId === serverId || !map.has(tempId)) continue;
        map.set(serverId, map.get(tempId));
        map.delete(tempId);
      }
      return Promise.resolve();
    },
    moveDrafts: (fromKey, toKey) => {
      const source = drafts.get(fromKey);
      if (source === undefined) return Promise.resolve();
      const target = bucket(drafts, toKey);
      for (const [draftKey, value] of source) {
        target.set(draftKey, structuredClone(value));
      }
      drafts.delete(fromKey);
      return Promise.resolve();
    },
    clearWorkspaceDrafts: (workspaceKey) => {
      drafts.delete(workspaceKey);
      return Promise.resolve();
    },
    readAttachment: (workspaceKey, commentId) =>
      Promise.resolve(attachments.get(workspaceKey)?.get(commentId)),
    writeAttachment: (workspaceKey, commentId, base64) => {
      counts.attachmentWrites += 1;
      bucket(attachments, workspaceKey).set(commentId, base64);
      return Promise.resolve();
    },
    deleteAttachments: (workspaceKey, commentIds) => {
      const map = attachments.get(workspaceKey);
      if (map !== undefined) {
        for (const id of commentIds) map.delete(id);
      }
      return Promise.resolve();
    },
    moveAttachments: (fromKey, toKey) => {
      const source = attachments.get(fromKey);
      if (source === undefined) return Promise.resolve();
      const target = bucket(attachments, toKey);
      for (const [commentId, base64] of source) {
        target.set(commentId, base64);
      }
      attachments.delete(fromKey);
      return Promise.resolve();
    },
    clearWorkspaceAttachments: (workspaceKey) => {
      attachments.delete(workspaceKey);
      return Promise.resolve();
    },
  };
}
