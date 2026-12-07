import { useCallback, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";

/**
 * Renders a server-generated chart PNG fetched with the session cookie.
 *
 * The chart endpoints return 404 when no image exists yet (e.g. a competition
 * whose line chart needs more snapshots, or S3 not configured). Fetching the
 * bytes ourselves lets us render nothing in that case instead of a broken
 * image icon — and avoids attaching an `onError` handler to a non-interactive
 * `<img>`.
 */
export function ChartImage(props: { src: string; alt: string }) {
  const { src, alt } = props;
  const query = useQuery({
    queryKey: ["scout", "chart-image", src],
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await fetch(src, { credentials: "include", signal });
      if (
        response.status === 401 ||
        response.status === 403 ||
        response.status === 404
      ) {
        return null;
      }
      if (!response.ok)
        throw new Error(
          `Could not load chart image (${response.status.toString()}).`,
        );
      return response.blob();
    },
  });
  // The data table remains the primary presentation while the optional chart
  // loads or is unavailable.
  const blob = Loaded.getOrElse(Loaded.strict(Loaded.fromQuery(query)), null);
  return blob === null ? null : <ChartBlobImage blob={blob} alt={alt} />;
}

type ObjectUrlEntry = {
  url: string;
  refs: number;
};

const objectUrls = new WeakMap<Blob, ObjectUrlEntry>();

function subscribeObjectUrl(blob: Blob, onStoreChange: () => void): () => void {
  const existing = objectUrls.get(blob);
  if (existing === undefined) {
    objectUrls.set(blob, { url: URL.createObjectURL(blob), refs: 1 });
    onStoreChange();
  } else {
    existing.refs += 1;
  }
  return () => {
    const entry = objectUrls.get(blob);
    if (entry === undefined) return;
    entry.refs -= 1;
    if (entry.refs <= 0) {
      objectUrls.delete(blob);
      URL.revokeObjectURL(entry.url);
    }
  };
}

function getServerObjectUrl(): null {
  return null;
}

function ChartBlobImage({ blob, alt }: { blob: Blob; alt: string }) {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeObjectUrl(blob, onStoreChange),
    [blob],
  );
  const getSnapshot = useCallback(
    () => objectUrls.get(blob)?.url ?? null,
    [blob],
  );
  const url = useSyncExternalStore(subscribe, getSnapshot, getServerObjectUrl);

  if (url === null) {
    return null;
  }
  return (
    <img
      src={url}
      alt={alt}
      className="w-full rounded-md border border-border"
    />
  );
}
