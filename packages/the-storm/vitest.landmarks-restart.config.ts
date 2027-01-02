import { paperTestConfig } from "./vitest.e2e.config.ts";

// Restarting Paper can rebind ports, so this acceptance owns its server.
export default paperTestConfig(["tests/landmarks-restart/*.e2e.test.ts"]);
