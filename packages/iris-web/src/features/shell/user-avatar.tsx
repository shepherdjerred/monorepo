import { Upload } from "lucide-react";
import {
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
} from "react";
import { z } from "zod";
import { announceStatus } from "#src/sync/announcer.ts";

const AvatarErrorSchema = z.object({ error: z.string().optional() });

let avatarVersion = 0;
const avatarListeners = new Set<() => void>();

function subscribeAvatar(listener: () => void): () => void {
  avatarListeners.add(listener);
  return () => {
    avatarListeners.delete(listener);
  };
}

function getAvatarVersion(): number {
  return avatarVersion;
}

function bumpAvatarVersion(): void {
  avatarVersion += 1;
  for (const listener of avatarListeners) listener();
}

export function UserAvatar({ size = 26 }: { readonly size?: number }) {
  const version = useSyncExternalStore(
    subscribeAvatar,
    getAvatarVersion,
    getAvatarVersion,
  );
  const [failedVersion, setFailedVersion] = useState<number | null>(null);
  const showImage = failedVersion !== version;
  const src =
    version === 0 ? "/api/avatar" : `/api/avatar?v=${String(version)}`;

  return (
    <span
      className="iris-account-avatar"
      style={{ width: `${String(size)}px`, height: `${String(size)}px` }}
      aria-hidden="true"
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          className="iris-account-avatar-img"
          onError={() => {
            setFailedVersion(version);
          }}
        />
      ) : (
        "JS"
      )}
    </span>
  );
}

export function SettingsAvatarRow({ hostName }: { readonly hostName: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined) return;
    setUploading(true);
    setError(null);
    try {
      const res = await fetch("/api/avatar", {
        method: "POST",
        headers: { "Content-Type": file.type || "image/jpeg" },
        body: file,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const parsed = AvatarErrorSchema.safeParse(
          await res.json().catch(() => null),
        );
        throw new Error(
          parsed.success && parsed.data.error !== undefined
            ? parsed.data.error
            : `Upload failed (${String(res.status)})`,
        );
      }
      bumpAvatarVersion();
      announceStatus("Updated profile photo.");
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="iris-avatar-settings-row">
      <div className="iris-account-chip">
        <UserAvatar size={36} />
        <div className="iris-avatar-meta">
          <strong>Jerred</strong>
          <span className="iris-message-meta">Host: {hostName}</span>
        </div>
      </div>
      <div>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="visually-hidden"
          onChange={(event) => {
            void handleFile(event);
          }}
        />
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          disabled={uploading}
          onClick={() => {
            inputRef.current?.click();
          }}
        >
          <Upload size={13} aria-hidden="true" />
          {uploading ? "Uploading…" : "Change photo"}
        </button>
      </div>
      {error === null ? null : (
        <p
          className="iris-message-meta"
          style={{ color: "var(--danger)", margin: 0, width: "100%" }}
        >
          {error}
        </p>
      )}
    </div>
  );
}
