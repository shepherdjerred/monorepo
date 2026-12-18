import { defineConfig } from "prisma/config";

// `prisma generate` reads no database, so DATABASE_URL is only passed through
// when set. `prisma migrate` has no URL to fall back on and fails loudly.
const databaseUrl = process.env["DATABASE_URL"];

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: databaseUrl === undefined ? {} : { url: databaseUrl },
});
