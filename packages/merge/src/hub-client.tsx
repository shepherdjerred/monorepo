import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { GitMergeIcon } from "lucide-react";
import { statusText } from "./client/queue-model.ts";
export function mergeStatusText(...args: Parameters<typeof statusText>) {
  return statusText(...args);
}

export const mergeHubClient = {
  id: "merge",
  title: "Merge",
  basePath: "/merge",
  icon: GitMergeIcon,
  nav: [
    {
      group: "Ops",
      label: "Merge",
      title: "Merge queue",
      path: "",
      icon: GitMergeIcon,
      keywords: ["pull requests", "merge batches", "CI", "git-spice", "stacks"],
    },
  ],
};

export const ActivityPage = queryComponent(
  "merge:ActivityPage",
  () => import("./client/activity/activity-page.tsx"),
);
export const MergePage = queryComponent(
  "merge:MergePage",
  () => import("./client/queue-page.tsx"),
);
