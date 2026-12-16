import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";

// Each page is its own chunk, so the uPlot and ops-model code only loads on
// the pages that render it. A page that reads path parameters takes them as
// props from its route.

export const HomePage = queryComponent("hub:HomePage", async () => {
  const module = await import("#client/home-page.tsx");
  return { default: module.HomePage };
});
export const PromotionPage = queryComponent("hub:PromotionPage", async () => {
  const module = await import("#client/promotion/page.tsx");
  await import("#client/promotion/promotion.css");
  return { default: module.PromotionPage };
});
export const ClusterPage = queryComponent("hub:ClusterPage", async () => {
  const module = await import("#client/ops/pages/cluster-page.tsx");
  return { default: module.ClusterPage };
});
export const ServicesPage = queryComponent("hub:ServicesPage", async () => {
  const module = await import("#client/ops/services-page.tsx");
  return { default: module.ServicesPage };
});
export const NewServicePage = queryComponent("hub:NewServicePage", async () => {
  const module = await import("#client/ops/new-service/new-service-page.tsx");
  return { default: module.NewServicePage };
});
export const ServicePage = queryComponent("hub:ServicePage", async () => {
  const module = await import("#client/ops/service-page.tsx");
  return { default: module.ServicePage };
});
export const InvestigatePage = queryComponent(
  "hub:InvestigatePage",
  async () => {
    const module = await import("#client/ops/investigate/investigate-page.tsx");
    return { default: module.InvestigatePage };
  },
);
export const MonorepoPage = queryComponent("hub:MonorepoPage", async () => {
  const module = await import("#client/ops/pages/monorepo-page.tsx");
  return { default: module.MonorepoPage };
});
export const CodeReviewPage = queryComponent("hub:CodeReviewPage", async () => {
  const module = await import("#client/ops/pages/code-review-page.tsx");
  return { default: module.CodeReviewPage };
});
export const FlowPage = queryComponent("hub:FlowPage", async () => {
  const module = await import("#client/ops/section-page.tsx");
  return { default: module.FlowPage };
});
export const RenovatePage = queryComponent("hub:RenovatePage", async () => {
  const module = await import("#client/ops/pages/renovate-page.tsx");
  return { default: module.RenovatePage };
});
export const ProductPage = queryComponent("hub:ProductPage", async () => {
  const module = await import("#client/ops/pages/product-page.tsx");
  return { default: module.ProductPage };
});
export const MaintenancePage = queryComponent(
  "hub:MaintenancePage",
  async () => {
    const module = await import("#client/ops/section-page.tsx");
    return { default: module.MaintenancePage };
  },
);
export const AiPage = queryComponent("hub:AiPage", async () => {
  const module = await import("#client/ops/ai-page.tsx");
  return { default: module.AiPage };
});
export const ReviewPage = queryComponent("hub:ReviewPage", async () => {
  const module = await import("#client/ops/review-page.tsx");
  return { default: module.ReviewPage };
});
export const ReportsPage = queryComponent("hub:ReportsPage", async () => {
  const module = await import("#client/reports/reports-page.tsx");
  return { default: module.ReportsPage };
});
export const ReportRunPage = queryComponent("hub:ReportRunPage", async () => {
  const module = await import("#client/reports/report-run-page.tsx");
  return { default: module.ReportRunPage };
});
export const DigestRunPage = queryComponent("hub:DigestRunPage", async () => {
  const module = await import("#client/reports/digest-run-page.tsx");
  return { default: module.DigestRunPage };
});
export const IncidentMailPage = queryComponent(
  "hub:IncidentMailPage",
  async () => {
    const module = await import("#client/reports/incident-mail-page.tsx");
    return { default: module.IncidentMailPage };
  },
);
export const TheStormPage = queryComponent("hub:TheStormPage", async () => {
  const module = await import("#client/ops/pages/the-storm-page.tsx");
  return { default: module.TheStormPage };
});
export const DashboardPage = queryComponent("hub:DashboardPage", async () => {
  const module = await import("#client/dashboard-page.tsx");
  return { default: module.DashboardPage };
});
export const HousePage = queryComponent("hub:HousePage", async () => {
  const module = await import("#client/house-page.tsx");
  return { default: module.HousePage };
});
export const AlertDetailPage = queryComponent(
  "hub:AlertDetailPage",
  async () => {
    const module = await import("#client/alert-detail-page.tsx");
    return { default: module.AlertDetailPage };
  },
);
export const HistoryPage = queryComponent("hub:HistoryPage", async () => {
  const module = await import("#client/history-page.tsx");
  return { default: module.HistoryPage };
});
export const SystemPage = queryComponent("hub:SystemPage", async () => {
  const module = await import("#client/system-page.tsx");
  return { default: module.SystemPage };
});
// The console-ui gallery: reachable from the palette, not the sidebar.
export const KitPage = queryComponent("hub:KitPage", async () => {
  const module = await import("#client/kit/kit-page.tsx");
  return { default: module.KitPage };
});
export const KitDetailPage = queryComponent("hub:KitDetailPage", async () => {
  const module = await import("#client/kit/kit-detail-page.tsx");
  return { default: module.KitDetailPage };
});
