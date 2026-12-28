import { shellQuote } from "#src/pipeline/shell/quote.ts";

// The extension can schedule an older checkout. Both commands use the
// checkout's existing receipt parser and its catalog, with no new CLI flags.
// The only data passed between the two workspaces is archive metadata.
const INDEPENDENT_RECEIPTS = "independent-site-archives";

const STAGE = `
import { SITE_ARCHIVE_METADATA_DIRECTORY as dir, siteArchivePublications } from "./scripts/ci/write-site-archive-handoff.ts";
import { writeJsonHandoff } from "./scripts/lib/ci/ci-handoff.ts";

const files = await Array.fromAsync(new Bun.Glob("*.json").scan({ cwd: dir, onlyFiles: true }));
const archives = [];
for (const file of files.sort()) archives.push(await Bun.file(dir + "/" + file).json());
siteArchivePublications([], archives);
await writeJsonHandoff("${INDEPENDENT_RECEIPTS}", archives);
`;

// Registration still reads both the aggregate and the Scout producer's own
// handoff and verifies they agree. Never publish a partial aggregate.
const JOIN = `
import { siteArchivePublications } from "./scripts/ci/write-site-archive-handoff.ts";
import { readRequiredHandoff, writeJsonHandoff } from "./scripts/lib/ci/ci-handoff.ts";

const [scout, sites] = await Promise.all([
  readRequiredHandoff("scout-site-artifacts"),
  readRequiredHandoff("${INDEPENDENT_RECEIPTS}"),
]);
const archives = JSON.parse(sites);
if (!Array.isArray(archives)) throw new Error("Expected an array of independent site archives");
await writeJsonHandoff("site-artifacts", siteArchivePublications(JSON.parse(scout), archives));
`;

export const STAGE_SITE_ARCHIVES = `bun --no-install -e ${shellQuote(STAGE)}`;
export const JOIN_SITE_ARCHIVES = `bun --no-install -e ${shellQuote(JOIN)}`;
