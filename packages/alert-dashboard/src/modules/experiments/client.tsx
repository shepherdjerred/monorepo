import { FlaskConicalIcon, PlusIcon } from "lucide-react";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";

import type { ClientModule, ModuleSearch } from "#client/platform/module.ts";

const API = "/api/experiments";

// The pages, each in its own chunk, served at `/experiments` by the route tree.

export const ListPage = queryComponent("hub-experiments:ListPage", async () => {
  const page = await import("@shepherdjerred/experiments/browser/list");
  return { default: () => <page.ExperimentsListPage api={API} /> };
});

export const NewPage = queryComponent("hub-experiments:NewPage", async () => {
  const page = await import("@shepherdjerred/experiments/browser/draft");
  return { default: () => <page.NewExperimentPage api={API} /> };
});

export const DetailPage = queryComponent(
  "hub-experiments:DetailPage",
  async () => {
    const page = await import("@shepherdjerred/experiments/browser/detail");
    return {
      default: ({ id }: { readonly id: string }) => (
        <page.ExperimentDetailPage api={API} id={id} />
      ),
    };
  },
);

const search: ModuleSearch = async (query, signal) => {
  const value = query.trim();
  if (value === "") return [];
  const { experimentsClient } =
    await import("@shepherdjerred/experiments/browser/client");
  const response = await experimentsClient(API).experiments.list.query(
    { q: value },
    { signal },
  );
  return response.items.slice(0, 6).map((item) => ({
    id: `experiment-${item.id}`,
    group: "Experiments",
    label: item.title,
    detail: item.owner,
    to: "/experiments/" + encodeURIComponent(item.id),
  }));
};

export const experimentsClientModule: ClientModule = {
  id: "experiments",
  title: "Experiments",
  icon: FlaskConicalIcon,
  basePath: "/experiments",
  nav: [
    {
      label: "Experiments",
      group: "AI & Agents",
      icon: FlaskConicalIcon,
      path: "",
      sidebarOrder: 40,
    },
  ],
  commands: [
    {
      id: "new",
      label: "New experiment",
      icon: PlusIcon,
      run: ({ navigate }) => {
        navigate("/experiments/new");
      },
    },
  ],
  search,
};
