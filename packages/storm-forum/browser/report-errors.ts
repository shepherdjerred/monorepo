// Reports unexpected failures on forum pages to Errors, including those of
// XenForo's own scripts. The host decides what is production; staging and
// local previews use another one.
import { reportStaticErrorsWithLoader } from "@shepherdjerred/bugsink-config/browser-on-demand-loader";

reportStaticErrorsWithLoader(
  {
    dsn: "https://0eed63cec1dd4ba1beb01de80c3d9436@logging.sjer.red/24",
    service: "storm-forum",
    hostname: location.hostname,
    allowedHosts: ["ts-mc.net"],
    production: true,
    // The image is identical for identical content, so it holds no version.
    release: undefined,
  },
  () => import("./errors.js"),
);
