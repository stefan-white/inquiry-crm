import "./website-test-loader.mjs";
import fs from "node:fs";
import mysql from "mysql2/promise";
import { checkCandidate, fixtureDatabase, verifyFixtureServer } from "./candidate-guard.mjs";

checkCandidate();
const source = fixtureDatabase(process.env.DATABASE_URL);
const connection = await mysql.createConnection(source.href);
try { await verifyFixtureServer(connection); } finally { await connection.end(); }
const [actor, file, mode] = process.argv.slice(2);
if (!/^[1-9]\d{0,18}$/.test(actor || "") || !file || !["--check", "--apply"].includes(mode) || process.argv.length !== 5)
  throw Error("Expected operator ID, private review package and --check or --apply; disposable candidates only.");
const { prisma } = await import("../src/lib/prisma.ts");
const { refreshReviewedWhatsApp } = await import("../src/lib/customer-mail/whatsapp-refresh.ts");
const dryRun = new Error("candidate dry run");
let result;
try {
  await prisma.$transaction(async tx => {
    result = await refreshReviewedWhatsApp(tx, BigInt(actor), JSON.parse(fs.readFileSync(file, "utf8")));
    if (mode === "--check") throw dryRun;
  }, { isolationLevel: "Serializable", timeout: 60000 });
} catch (error) { if (error !== dryRun) throw error; }
finally { await prisma.$disconnect(); }
console.log(JSON.stringify({ mode, ...result, productionWrites: 0 }));
