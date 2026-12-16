import "dotenv/config";
import { hash } from "bcryptjs";
import mysql from "mysql2/promise";

const { DATABASE_URL, ADMIN_USERNAME, ADMIN_EMAIL, ADMIN_NICKNAME, ADMIN_PASSWORD } = process.env;
if (!DATABASE_URL || !ADMIN_USERNAME || !ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 16)
  throw Error("Complete the database and administrator settings in .env first.");
const target = new URL(DATABASE_URL);
if (target.protocol !== "mysql:" || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
    || !/^\/[a-zA-Z0-9_]+$/.test(target.pathname) || target.search || target.hash)
  throw Error("Initial setup requires a local MySQL database without URL options.");
const db = await mysql.createConnection(DATABASE_URL);
try {
  const passwordHash = await hash(ADMIN_PASSWORD, 12);
  await db.beginTransaction();
  const [rows] = await db.query("SELECT id FROM users LIMIT 1 FOR UPDATE");
  if (rows.length) throw Error("Initial setup only works with an empty users table.");
  await db.execute(
    "INSERT INTO users (username,email,password_hash,nickname,role,status,created_at,updated_at) VALUES (?,?,?,?,'admin',1,NOW(),NOW())",
    [ADMIN_USERNAME, ADMIN_EMAIL, passwordHash, ADMIN_NICKNAME || ADMIN_USERNAME],
  );
  await db.commit();
  console.log("Initial administrator created. Sign in at /console/login.");
} catch (error) {
  await db.rollback();
  console.error(error.message?.startsWith("Initial setup") ? error.message : "Administrator setup failed. Check migrations and permissions.");
  process.exitCode = 1;
} finally {
  await db.end();
}
