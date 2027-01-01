import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Chip } from "@shepherdjerred/console-ui";
import type { ScoutImageReviewState } from "@shepherdjerred/ops-model/support/moderation.ts";
import { z } from "zod";

const TextSchema = z.object({ body: z.string() });
const RetrySchema = z.object({ queued: z.boolean() });

function ProtectedImage({ url }: { url: string }) {
  return (
    <img
      className="support-screenshot"
      src={url}
      alt="Support screenshot"
      loading="lazy"
    />
  );
}

function imageDataUrl(image: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener(
      "load",
      () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else reject(new Error("Image unavailable"));
      },
      { once: true },
    );
    reader.addEventListener(
      "error",
      () => {
        reject(new Error("Image unavailable"));
      },
      { once: true },
    );
    reader.readAsDataURL(image);
  });
}

export function ModeratedContent({
  caseId,
  sourceKey,
  state,
  image = false,
}: {
  caseId: string;
  sourceKey: string;
  state: ScoutImageReviewState;
  image?: boolean;
}) {
  const url = `/api/support-content/${encodeURIComponent(caseId)}/${encodeURIComponent(sourceKey)}`;
  const reveal = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const response = await fetch(url, {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("Content unavailable");
      if (image) return imageDataUrl(await response.blob());
      return TextSchema.parse(await response.json()).body;
    },
  });
  if (state === "archive-unavailable")
    return <Chip severity="warning">Image unavailable</Chip>;
  if (state === "pending")
    return <Chip>Checking {image ? "image" : "text"}</Chip>;
  if (state === "unavailable")
    return <RetryModeration caseId={caseId} url={url} image={image} />;
  if (state === "cleared")
    return image ? (
      <a href={url} target="_blank" rel="noreferrer" aria-label="Open image">
        <ProtectedImage url={url} />
      </a>
    ) : null;
  if (reveal.data !== undefined) {
    return (
      <div>
        {image ? <ProtectedImage url={reveal.data} /> : <p>{reveal.data}</p>}
        <Button
          onClick={() => {
            reveal.reset();
          }}
        >
          Hide content
        </Button>
      </div>
    );
  }
  return (
    <div className="support-row support-row-wrap">
      <Chip severity="warning">Flagged {image ? "image" : "text"}</Chip>
      <Button
        disabled={reveal.isPending}
        onClick={() => {
          reveal.mutate();
        }}
      >
        {reveal.isPending ? "Opening…" : "Click to view"}
      </Button>
      {reveal.isError && <span role="alert">Content unavailable.</span>}
    </div>
  );
}

function RetryModeration({
  caseId,
  url,
  image,
}: {
  caseId: string;
  url: string;
  image: boolean;
}) {
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: async () => {
      const response = await fetch(`${url}/retry`, {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error("Could not retry this check");
      return RetrySchema.parse(await response.json());
    },
    onSuccess: async ({ queued }) => {
      if (!queued) return;
      await queryClient.invalidateQueries({
        queryKey: ["support"],
        predicate: ({ queryKey }) =>
          queryKey[2] === "detail" && queryKey[3] === caseId,
      });
    },
  });
  return (
    <div className="support-row support-row-wrap">
      <Chip severity="warning">
        {retry.data?.queued === true
          ? "Check queued"
          : `${image ? "Image" : "Text"} unavailable`}
      </Chip>
      {retry.data?.queued !== true && (
        <Button
          disabled={retry.isPending}
          onClick={() => {
            retry.mutate();
          }}
        >
          Retry check
        </Button>
      )}
      {(retry.isError || retry.data?.queued === false) && (
        <span role="alert">Could not retry this check.</span>
      )}
    </div>
  );
}
