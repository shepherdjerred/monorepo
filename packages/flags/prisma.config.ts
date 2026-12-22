import { env } from "node:process";
import { defineConfig } from "prisma/config";

const config = defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url:
      env["FLAGS_DATABASE_URL"] ??
      env["DATABASE_URL"] ??
      "postgres://postgres@127.0.0.1:5471/flags",
  },
});

export default config;
