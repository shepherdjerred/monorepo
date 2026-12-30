import { BROWSER_HELP, runBrowserServerScript } from "./helpers.ts";
import {
  handleCaptureSubcommand,
  handleEmulationSubcommand,
  handleEvalSubcommand,
  handleFrameSubcommand,
  handleNetworkSubcommand,
  handleReadVerb,
  handleRecordSubcommand,
  handleScreenshotSubcommand,
  handleWaitSubcommand,
} from "./inspect.ts";
import {
  handleActionVerb,
  handleFillSecretSubcommand,
  handleNavSubcommand,
  handleOpenSubcommand,
  handleSnapSubcommand,
  handleTabStateSubcommand,
  handleTabSubcommand,
} from "./interact.ts";
import {
  handleDaemonSubcommand,
  handleDoctorSubcommand,
  handleProfileSubcommand,
  handleReapSubcommand,
  handleSessionSubcommand,
} from "./lifecycle.ts";
import { handleReportsSubcommand } from "./reports.ts";

const HANDLERS: Readonly<Record<string, (args: string[]) => Promise<void>>> = {
  daemon: handleDaemonSubcommand,
  setup: (args) => runBrowserServerScript("setup-cli.ts", args),
  upgrade: (args) =>
    runBrowserServerScript("setup-cli.ts", ["--upgrade", ...args]),
  diff: (args) => runBrowserServerScript("diff-cli.ts", args),
  doctor: handleDoctorSubcommand,
  reap: handleReapSubcommand,
  reports: handleReportsSubcommand,
  session: handleSessionSubcommand,
  profile: handleProfileSubcommand,
  open: handleOpenSubcommand,
  nav: handleNavSubcommand,
  tab: handleTabSubcommand,
  snap: handleSnapSubcommand,
  click: (args) => handleActionVerb("click", args),
  dblclick: (args) => handleActionVerb("dblclick", args),
  fill: (args) => handleActionVerb("fill", args),
  "fill-secret": handleFillSecretSubcommand,
  "tab-state": handleTabStateSubcommand,
  type: (args) => handleActionVerb("type", args),
  press: (args) => handleActionVerb("press", args),
  hover: (args) => handleActionVerb("hover", args),
  select: (args) => handleActionVerb("select", args),
  check: (args) => handleActionVerb("check", args),
  uncheck: (args) => handleActionVerb("uncheck", args),
  scroll: (args) => handleActionVerb("scroll", args),
  text: (args) => handleReadVerb("text", args),
  html: (args) => handleReadVerb("html", args),
  url: (args) => handleReadVerb("url", args),
  console: (args) => handleReadVerb("console", args),
  errors: (args) => handleReadVerb("errors", args),
  network: handleNetworkSubcommand,
  frame: handleFrameSubcommand,
  emulation: handleEmulationSubcommand,
  wait: handleWaitSubcommand,
  eval: handleEvalSubcommand,
  screenshot: handleScreenshotSubcommand,
  capture: handleCaptureSubcommand,
  record: handleRecordSubcommand,
};

export async function handleBrowserCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help"
  ) {
    console.log(BROWSER_HELP);
    return;
  }

  const handler = HANDLERS[subcommand];
  if (handler === undefined) {
    throw new Error(
      `Unknown browser subcommand "${subcommand}". Run \`toolkit browser --help\`.`,
    );
  }
  await handler(args);
}
