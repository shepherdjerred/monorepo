import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { GitMergeIcon } from "lucide-react";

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

export const MergePage = queryComponent(
  "merge:MergePage",
  () => import("./queue-page.tsx"),
);
