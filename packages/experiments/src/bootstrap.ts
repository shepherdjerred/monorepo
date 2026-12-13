import path from "node:path";
import { z } from "zod";
import {
  createInternalExperimentServer,
  createPublicExperimentServer,
} from "./app.ts";
import { createOperatorVerifier } from "./operator-identity.ts";
import { createPostgresExperimentStore } from "./postgres.ts";

const port = z.coerce.number().int().min(1024).max(65_535);
const config = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/u }),
    HOST: z.string().min(1).default("0.0.0.0"),
    PORT: port.default(7407),
    INTERNAL_PORT: port.default(7408),
    EXPERIMENTS_MACHINE_TOKEN: z.string().min(1),
    EXPERIMENTS_HUB_TOKEN: z.string().min(1),
    EXPERIMENTS_PUBLIC_ORIGIN: z.url({ protocol: /^https?$/u }),
    EXPERIMENTS_OPERATOR_LOGINS: z
      .string()
      .transform((logins) =>
        logins
          .split(",")
          .map((login) => login.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().max(200)).min(1)),
    EXPERIMENTS_INGRESS_IDENTITY_DIR: z.string().min(1),
  })
  .refine(
    (env) => env.PORT !== env.INTERNAL_PORT,
    "Use different public and internal ports",
  )
  .refine(
    (env) => env.EXPERIMENTS_MACHINE_TOKEN !== env.EXPERIMENTS_HUB_TOKEN,
    "Use different Toolkit and Hub credentials",
  )
  .parse(Bun.env);

const store = createPostgresExperimentStore(config.DATABASE_URL);
const human = createOperatorVerifier({
  ingressNamespace: "experiments",
  ingressName: "experiments-experiments-ingress-ingress",
  serviceName: "experiments",
  port: config.PORT,
  host: "experiments",
  identityDirectory: config.EXPERIMENTS_INGRESS_IDENTITY_DIR,
  operatorLogins: config.EXPERIMENTS_OPERATOR_LOGINS,
  publicOrigin: config.EXPERIMENTS_PUBLIC_ORIGIN,
});
const internalServer = createInternalExperimentServer({
  store,
  hostname: config.HOST,
  port: config.INTERNAL_PORT,
  hubToken: config.EXPERIMENTS_HUB_TOKEN,
  operatorLogins: config.EXPERIMENTS_OPERATOR_LOGINS,
});
const publicServer = createPublicExperimentServer({
  store,
  hostname: config.HOST,
  port: config.PORT,
  machineToken: config.EXPERIMENTS_MACHINE_TOKEN,
  verifyOperator: human,
  browserRoot: path.resolve(import.meta.dir, "../dist/client"),
  // The public listener owns the signals: it drains, then stops the internal
  // one and closes the database.
  onShutdown: async () => {
    await internalServer.stop();
    await store.close();
  },
});
internalServer.start({ handleSignals: false });
publicServer.start();
