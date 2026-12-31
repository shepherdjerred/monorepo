import { expect, test } from "vitest";
import {
  adapterScope,
  missingScoutCredentials,
  requireAdapter,
  requireDeliveryAdapter,
} from "#src/access.ts";
import { loadBootstrap, machineCredentials } from "#src/config.ts";

test("gives Scout distinct stage, intake, and approved delivery privileges", () => {
  const credentials = machineCredentials(
    loadBootstrap({
      DATABASE_URL: "postgres://127.0.0.1/support",
      SUPPORT_SCOUT_WEB_BETA_TOKEN: "w".repeat(32),
      SUPPORT_SCOUT_DISCORD_BETA_TOKEN: "d".repeat(32),
      SUPPORT_SCOUT_DELIVERY_BETA_TOKEN: "b".repeat(32),
      SUPPORT_SCOUT_DELIVERY_PROD_TOKEN: "p".repeat(32),
    }),
  );
  const beta = {
    product: "scout",
    environment: "beta",
    channel: "scout-discord",
  } as const;
  const prod = { ...beta, environment: "prod" } as const;
  const web = { ...beta, channel: "scout-web" } as const;
  const identity = (id: string) => {
    const machine = credentials.find((credential) => credential.id === id);
    if (machine === undefined) throw new Error("Expected a Scout machine");
    return { kind: "machine", id, scopes: machine.scopes } as const;
  };
  const sender = identity("scout-discord-beta");
  const worker = identity("scout-delivery-beta");
  expect(missingScoutCredentials(credentials, "beta")).toEqual([]);
  expect(missingScoutCredentials(credentials, "prod")).toEqual([
    "Scout web credential",
    "Scout Discord credential",
  ]);
  expect(
    missingScoutCredentials(
      credentials.filter(({ id }) => id !== "scout-delivery-beta"),
      "beta",
    ),
  ).toEqual(["Scout activity worker credential"]);
  expect(identity("scout-web-beta").scopes).toEqual([adapterScope(web)]);
  expect(() => requireAdapter(sender, beta)).not.toThrow();
  expect(() => requireDeliveryAdapter(sender, beta)).toThrow(
    "worker credential",
  );
  expect(() => requireDeliveryAdapter(worker, beta)).not.toThrow();
  expect(worker.scopes).toContain(
    "support:adapter:scout:beta:scout-attachments",
  );
  expect(sender.scopes).not.toContain(
    "support:adapter:scout:beta:scout-attachments",
  );
  expect(worker.scopes).toContain(
    "support:adapter:scout:beta:scout-notifications",
  );
  expect(sender.scopes).not.toContain(
    "support:adapter:scout:beta:scout-notifications",
  );
  expect(worker.scopes).not.toContain(
    "support:adapter:scout:prod:scout-notifications",
  );
  expect(() => requireDeliveryAdapter(worker, prod)).toThrow(
    "worker credential",
  );
  expect(() => requireDeliveryAdapter(worker, web)).toThrow(
    "worker credential",
  );
  expect(() => requireAdapter(worker, beta)).toThrow("cannot access");
});
