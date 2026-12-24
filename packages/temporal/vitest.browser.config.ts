import path from "node:path";
import { env } from "node:process";

const reportRoot = env["CI_BROWSER_TEST_JUNIT_DIR"];

/**
 * These suites run in Vitest's normal mode and drive a real Chromium through
 * the browser service, so they need the browsers only the ci-playwright image has. They
 * take no part in Istanbul coverage, which measures browser-mode suites.
 */
export default {
  root: import.meta.dirname,
  test: {
    include: ["test/**/*.integration.test.ts"],
    reporters:
      reportRoot === undefined
        ? ["default"]
        : [
            "default",
            [
              "junit",
              {
                outputFile: path.join(
                  reportRoot,
                  "shepherdjerred__temporal",
                  "vitest-browser.xml",
                ),
              },
            ],
          ],
  },
};
