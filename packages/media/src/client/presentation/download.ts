import { DOWNLOAD_PROGRESS_MAX_AGE_MS, type RequestList } from "#shared/api.ts";

type Request = RequestList[number];

export type DownloadDetail = { text: string; expiresAt: number };

function etaText(seconds: number | null): string {
  if (seconds === null) return "ETA unavailable";
  if (seconds < 60) return "Less than 1 min left";
  if (seconds < 3600)
    return `About ${String(Math.round(seconds / 60))} min left`;
  const days = seconds >= 86_400;
  const amount = Math.round(seconds / (days ? 86_400 : 3600));
  const unit = days ? "day" : "hour";
  return `About ${String(amount)} ${unit}${amount === 1 ? "" : "s"} left`;
}

export function downloadDetail(
  rows: readonly Request[],
  now: number,
): DownloadDetail | null {
  const downloading = rows.filter(
    (row) => row.media.availability === "downloading",
  );
  const samples = downloading.flatMap((row) => {
    const download = row.download;
    if (download === undefined) return [];
    const observedAt = Date.parse(download.observedAt);
    const expiresAt = observedAt + DOWNLOAD_PROGRESS_MAX_AGE_MS;
    return observedAt <= now && now < expiresAt
      ? [{ row, download, expiresAt }]
      : [];
  });
  const [first] = samples;
  if (first === undefined) return null;

  const expiresAt = Math.min(...samples.map((sample) => sample.expiresAt));
  const episode = first.row.media.kind === "episode";
  const transfers = new Set(
    samples.map((sample) => sample.download.transferGroup),
  );
  if (!episode && transfers.size > 1) {
    return {
      text: `${String(transfers.size)} editions downloading`,
      expiresAt,
    };
  }
  if (episode && (transfers.size > 1 || samples.length < downloading.length)) {
    return {
      text: `${String(downloading.length)} episodes downloading`,
      expiresAt,
    };
  }

  const percent = Math.min(99, Math.round(first.download.progress * 100));
  const { seasonNumber, episodeNumber } = first.row.media;
  const parts = [
    `${String(percent)}% complete`,
    etaText(first.download.etaSeconds),
  ];
  if (episode) {
    if (downloading.length > 1) parts.unshift("Shared pack download");
    else if (seasonNumber === null || episodeNumber === null)
      parts.unshift("Episode download");
    else
      parts.unshift(
        `Season ${String(seasonNumber)}, episode ${String(episodeNumber)} download`,
      );
  }
  return { text: parts.join(" · "), expiresAt };
}
