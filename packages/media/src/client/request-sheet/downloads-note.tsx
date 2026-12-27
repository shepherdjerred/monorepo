import { useQuery } from "@tanstack/react-query";
import { DownloadsStatusSchema } from "#shared/household/downloads.ts";
import { queryClient, readApi } from "#client/api.ts";
import { Note } from "./controls.tsx";

/**
 * Says so while downloads are switched off. It is only a notice, so a status
 * that cannot be read leaves the sheet as it is.
 */
export function DownloadsNote() {
  const status = useQuery(
    {
      queryKey: ["downloads-status"],
      queryFn: () => readApi("/downloads/status", DownloadsStatusSchema),
    },
    queryClient,
  );
  if (status.data?.enabled !== false) return null;
  return (
    <Note>
      Your request will be saved, but downloads are switched off right now.
    </Note>
  );
}
