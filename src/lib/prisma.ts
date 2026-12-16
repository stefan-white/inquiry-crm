import { PrismaClient } from "@/generated/prisma/client";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  prismaGeneratedWith?: typeof PrismaClient;
};

function parseBoolean(value: string | null) {
  if (value === null) return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

function createPrismaClient() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set");
  }

  const url = new URL(databaseUrl);
  const adapter = new PrismaMariaDb({
    host: url.hostname,
    port: Number(url.port) || 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ""),
    timezone: url.searchParams.get("timezone") ?? "+00:00",
    allowPublicKeyRetrieval:
      parseBoolean(url.searchParams.get("allowPublicKeyRetrieval")) ?? true,
    cachingRsaPublicKey:
      url.searchParams.get("cachingRsaPublicKey") ?? undefined,
    rsaPublicKey: url.searchParams.get("rsaPublicKey") ?? undefined,
    ssl: parseBoolean(url.searchParams.get("ssl")),
  });
  return new PrismaClient({ adapter });
}

// A regenerated client has a new constructor. Reuse the pool across ordinary
// dev reloads, but never serve a new schema through the previous generation.
const cached = globalForPrisma.prisma;
const production = process.env.NODE_ENV === "production";
export const prisma =
  cached && (production || globalForPrisma.prismaGeneratedWith === PrismaClient) ? cached : createPrismaClient();

if (cached !== prisma) {
  globalForPrisma.prisma = prisma;
  globalForPrisma.prismaGeneratedWith = PrismaClient;
  if (cached) void cached.$disconnect().catch(() => {});
}
