import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url:
      process.env["DATABASE_URL"] ?? "postgres://scythe@127.0.0.1:5472/scythe",
  },
});
