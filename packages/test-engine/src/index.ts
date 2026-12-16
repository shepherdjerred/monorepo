import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
} from "@shepherdjerred/bugsink-config/server";
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";
import { initTestEngineBehavior } from "./config.ts";
import { startServer } from "./server.ts";

initServerErrorReporting();
const tracing = initServerTracing({ serviceName: "test-engine" });

let runtimeShutdown: (() => Promise<void>) | undefined;

try {
  const runtime = await initTestEngineBehavior();
  runtimeShutdown = runtime.shutdown;
  const { close } = startServer(
    runtime.bootstrap.PORT,
    runtime.bootstrap.HOST,
    runtime.bootstrap,
    () => runtime.behavior.value("ingestEnabled"),
  );
  const stop = async () => {
    await close();
    await runtime.shutdown();
    await Promise.all([tracing.shutdown(), flushServerErrors()]);
  };
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());
} catch (error) {
  reportServerError(error);
  await Promise.allSettled([
    runtimeShutdown?.(),
    tracing.shutdown(),
    flushServerErrors(),
  ]);
  throw error;
}
