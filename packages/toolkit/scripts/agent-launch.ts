import { handleProxyEnv } from "#commands/llm-proxy-env.ts";

// Only prepare the launch environment. Keep the actual process attached
// directly to the calling shell for ConPTY, Ctrl+C and recovery.
async function main(): Promise<void> {
  try {
    const [command, sub, action, ...args] = process.argv.slice(2);
    if (command !== "llm" || sub !== "proxy" || action !== "env") {
      throw new Error("Expected llm proxy env");
    }
    await handleProxyEnv(args);
  } catch {
    // Configuration validation errors can contain a proxy URL.
    console.error(
      "agent-launch: invalid arguments or LLM gateway configuration",
    );
    process.exitCode = 1;
  }
}

void main();
