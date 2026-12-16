import "dotenv/config";
import { hash } from "bcryptjs";
import mysql from "mysql2/promise";
import { maintenanceGate } from "./operation-policy.mjs";

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

async function main() {
  const release = await maintenanceGate("seed-admin");
  if (!release) return;
  try {
  const username = process.env.ADMIN_USERNAME || "admin";
  const email = requiredEnv("ADMIN_EMAIL");
  const password = requiredEnv("ADMIN_PASSWORD");
  const nickname = process.env.ADMIN_NICKNAME || "管理员";

  if (password.length < 12) {
    throw new Error("ADMIN_PASSWORD must be at least 12 characters");
  }

  const connection = await mysql.createConnection(requiredEnv("DATABASE_URL"));
  const passwordHash = await hash(password, 12);

  await connection.execute(
    `INSERT INTO users (username, email, password_hash, nickname, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', 1, NOW(), NOW())
     ON DUPLICATE KEY UPDATE
       email = VALUES(email),
       password_hash = VALUES(password_hash),
       nickname = VALUES(nickname),
       role = 'admin',
       status = 1,
       deleted_at = NULL,
       updated_at = NOW()`,
    [username, email, passwordHash, nickname]
  );

  await connection.end();
  console.log(JSON.stringify({ updated: 1, role: "admin", status: 1 }));
  } finally { release(); }
}

main().catch(() => {
  console.error("Administrator update refused or failed.");
  process.exit(1);
});
