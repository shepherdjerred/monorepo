#!/usr/bin/env bun
/** Build and publish an immutable site archive. Delivery alone activates it. */
import path from "node:path";
import { prepareStaticSite } from "../lib/sites/build.ts";
import { submitIndexNowUrls } from "../lib/sites/indexnow.ts";
import { publishStaticSiteArchive } from "../lib/static-site-publication.ts";

const args = Bun.argv.slice(2);
const dryRun = args.includes("--dry-run");
const selection = await prepareStaticSite(args, dryRun);
if (selection !== null) {
  if (!dryRun) {
    await publishStaticSiteArchive({
      bucket: selection.bucket,
      source: selection.source,
      metadataDirectory: path.join(selection.root, ".delivery-artifacts"),
    });
    const indexNow = await submitIndexNowUrls({
      siteUrl: selection.url,
      distDir: selection.source,
      dryRun,
    });
    if (indexNow.status === "submitted") {
      console.log(
        `IndexNow: submitted ${String(indexNow.urls.length)} URL(s) for ${indexNow.host} (HTTP ${String(indexNow.httpStatus)})`,
      );
    } else if (indexNow.status === "failed") {
      console.warn(
        `IndexNow: non-fatal submission failure for ${indexNow.host}: ${indexNow.reason}`,
      );
    } else {
      console.log(`IndexNow: skipped ${indexNow.host} (${indexNow.reason})`);
    }
  }
  console.log(`Published ${selection.bucket}; activation belongs to Delivery`);
}
