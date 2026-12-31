import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noHardcodedInfraHosts } from "./rule.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester();

ruleTester.run("no-hardcoded-infra-hosts", noHardcodedInfraHosts, {
  valid: [
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const url = "https://example.com/api";',
    },
    {
      filename: "packages/antispam/src/client/form.tsx",
      code: 'const placeholder = "e.g. recruiter@example.com or leaked@sjer.red";',
    },
    {
      filename: "packages/mail/src/sender.ts",
      code: 'const from = "jerred@sjer.red";',
    },
    {
      filename: "packages/mail/src/sender.ts",
      code: 'const from = "alerts@mail.sjer.red";',
    },
    {
      filename: "packages/mail/src/sender.ts",
      code: "const from = `${user}@sjer.red`;",
    },
    {
      filename: "packages/toolkit/src/paths.ts",
      code: 'const dir = "packages/sjer.red/src/pages";',
    },
    {
      filename: "packages/ops-model/src/services.ts",
      code: 'export const HUB = "https://hub.tailnet-1a49.ts.net";',
    },
    {
      filename: "packages/homelab/src/cdk8s/apps/hub.ts",
      code: 'export const SVC = "http://hub.hub.svc.cluster.local:3000";',
    },
    {
      filename: "packages/homelab-cdktn/src/dns.ts",
      code: 'export const ZONE = "sjer.red";',
    },
    {
      filename: "packages/config/src/defaults.ts",
      code: 'export const URL = "https://scout.sjer.red";',
    },
    {
      filename: "packages/delivery/src/config.ts",
      code: 'export const DEFAULT = "https://delivery.tailnet-1a49.ts.net";',
    },
    {
      filename: "packages/delivery/src/config/urls.ts",
      code: 'export const DEFAULT = "https://delivery.tailnet-1a49.ts.net";',
    },
    {
      filename: "packages/delivery/src/env.ts",
      code: 'export const DEFAULT = "http://redis.redis.svc.cluster.local:6379";',
    },
    {
      filename: "packages/sjer.red/src/layouts/Base.astro.ts",
      code: 'export const SITE = "https://sjer.red";',
    },
    {
      filename: "packages/docs/src/sidebar.ts",
      code: 'export const SITE = "https://docs.sjer.red";',
    },
    {
      filename: "packages/delivery/src/server/client.test.ts",
      code: 'const url = "https://hub.tailnet-1a49.ts.net";',
    },
    {
      filename: "packages/delivery/src/fixtures/urls.ts",
      code: 'const url = "https://scout.sjer.red";',
    },
    {
      filename: "scripts/tools/check.ts",
      code: 'const url = "https://hub.tailnet-1a49.ts.net";',
    },
    {
      filename: "packages/delivery/vite.config.ts",
      code: 'const proxy = "https://delivery.tailnet-1a49.ts.net";',
    },
  ],
  invalid: [
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const url = "https://hub.tailnet-1a49.ts.net/api";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const url = "http://redis.default.svc.cluster.local:6379";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const url = "https://scout.sjer.red/api";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const url = "https://sjer.red/rss.xml";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const domain = "sjer.red";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const url = `https://${service}.tailnet-1a49.ts.net/health`;",
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const url = `http://${svc}.${ns}.svc.cluster.local:8080`;",
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const url = `https://${sub}.sjer.red/status`;",
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const dsn = "https://public@logging.sjer.red/2";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const dsn = "https://public@sjer.red/2";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: 'const dsn = "https://user:pass@errors.sjer.red/1";',
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const dsn = `https://${key}@logging.sjer.red/${id}`;",
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const url = `https://scout.sjer.red${path}`;",
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const url = `https://hub.tailnet-1a49.ts.net${path}`;",
      errors: [{ messageId: "hardcodedHost" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const dsn = `https://${key}@logging.sjer.red${path}`;",
      errors: [{ messageId: "hardcodedHost" }],
    },
  ],
});
