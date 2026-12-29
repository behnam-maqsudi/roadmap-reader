// prisma.config.ts — پیکربندی Prisma 7 (نام فایل باید همین باشد تا CLI پیدایش کند)
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL! },
});
