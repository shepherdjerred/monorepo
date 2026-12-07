import { defineConfig } from "prisma/config";

const config = defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url:
      process.env["SECURITY_DATABASE_URL"] ??
      "postgres://postgres@127.0.0.1:5471/security",
  },
});

export default config;
