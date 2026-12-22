import { env } from "node:process";
import { defineConfig } from "prisma/config";

const config = defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url: env["DATABASE_URL"] ?? "postgres://postgres@127.0.0.1:5471/mail",
  },
});

export default config;
