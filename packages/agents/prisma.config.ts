import { defineConfig } from "prisma/config";

const config = defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url:
      process.env["AGENTS_DATABASE_URL"] ??
      process.env["DATABASE_URL"] ??
      "postgres://postgres@127.0.0.1:7462/agents",
  },
});

export default config;
