import { z } from "zod";
import {
  isCompleteMain,
  maintenanceGithub,
  maintenancePipeline,
  recentMaintenancePipelines,
  required,
} from "./ci-maintenance-client.ts";

const SOURCE = z.string().regex(/^[a-f0-9]{40}$/u);
const pipelineUrl = (number: number) =>
  `${required("WOODPECKER_URL").replace(/\/$/u, "")}/repos/${required("WOODPECKER_REPO_ID")}/pipeline/${number.toString()}`;

/** Select a complete verified push; Delivery independently checks ancestry and order. */
async function newestVerifiedMain(policy: "head" | "verified-ancestor") {
  let head: string | undefined;
  if (policy === "head") {
    const github = await maintenanceGithub();
    const response = await github.rest.repos.getBranch({
      owner: "shepherdjerred",
      repo: "monorepo",
      branch: "main",
    });
    head = SOURCE.parse(response.data.commit.sha);
  }
  const pushes = await recentMaintenancePipelines("push");
  const matches = pushes
    .filter(
      (pipeline) =>
        pipeline.event === "push" &&
        pipeline.ref === "refs/heads/main" &&
        (head === undefined || pipeline.commit === head) &&
        pipeline.status === "success",
    )
    .toSorted((a, b) => b.number - a.number);
  for (const candidate of matches) {
    const sourceRevision = SOURCE.parse(candidate.commit);
    const details = await maintenancePipeline(candidate.number);
    if (
      details.number === candidate.number &&
      details.event === "push" &&
      isCompleteMain(details, sourceRevision)
    )
      return { sourceRevision, sourceCiUrl: pipelineUrl(candidate.number) };
  }
  return null;
}

export const imageRefreshCiActivities = {
  selectImageRefreshSource: newestVerifiedMain,
};
export type ImageRefreshCiActivities = typeof imageRefreshCiActivities;
