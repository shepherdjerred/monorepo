import { runAuditCli } from "./audit.ts";
import { runCheckCli } from "./check.ts";
import { runPublishCli } from "./publish.ts";

const [command = "", ...rest] = process.argv.slice(2);

switch (command) {
  case "audit":
    await runAuditCli(rest);
    break;
  case "check":
    await runCheckCli(rest);
    break;
  case "publish":
    await runPublishCli(rest);
    break;
  default:
    console.error("Usage: cli.ts <audit|check|publish> [args...]");
    process.exit(2);
}
