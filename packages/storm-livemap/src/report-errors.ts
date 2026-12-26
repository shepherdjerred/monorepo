/** Imported first, so a failure while the other modules load is reported. */
import { reportStaticErrorsOnDemand } from "@shepherdjerred/bugsink-config/browser-on-demand";

reportStaticErrorsOnDemand({
  dsn: "https://9eff368596be4b3dbc8b0116e92ff2dc@logging.sjer.red/20",
  service: "storm-livemap",
  hostname: location.hostname,
  allowedHosts: ["livemap.ts-mc.net"],
  production: import.meta.env.PROD,
  // The built file name holds the content hash. A version from the image build
  // would change the Minecraft server's image on every commit.
  release: new URL(import.meta.url).pathname.split("/").at(-1),
});
