import * as analytics from "./analytics.ts";
import * as antispam from "./antispam.ts";
import * as ddns from "./ddns-workflow.ts";
import * as etcdSnapshot from "./etcd-snapshot.ts";

export const infraWorkflows = {
  ...analytics,
  ...antispam,
  ...ddns,
  ...etcdSnapshot,
};
