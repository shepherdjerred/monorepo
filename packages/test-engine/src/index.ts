import { startServer } from "./server.ts";

startServer(Number(Bun.env["PORT"] ?? "7420"), Bun.env["HOST"] ?? "0.0.0.0");
