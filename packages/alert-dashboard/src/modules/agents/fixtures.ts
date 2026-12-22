import { createFixtureAgentsServer } from "@shepherdjerred/agents/server";

import type { ServerModule } from "#server/platform/module";

import { createAgentsServerModule } from "./server.ts";

export async function createFixtureAgentsServerModule(): Promise<ServerModule> {
  const fixtureServer = await createFixtureAgentsServer();
  return createAgentsServerModule({
    origin: "http://agents.fixture.local",
    token: "fixture-agents-hub-token",
    authorize: () => Promise.resolve(null),
    fetch: (input, init) => {
      const url = typeof input === "string" ? input : input.href;
      return Promise.resolve(fixtureServer.app.request(url, init));
    },
  });
}
