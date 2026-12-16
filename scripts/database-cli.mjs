// Only used by operator-invoked backup/restore commands.
import "dotenv/config";
import { once } from "node:events";
import { spawn } from "node:child_process";
export function database() {
  const url = new URL(process.env.DATABASE_URL);
  const name = decodeURIComponent(url.pathname.slice(1));
  if (!name || /[\/\\\0]/.test(name) || name.startsWith("-")) throw new Error("Invalid database name");
  return { name, host: url.hostname, port: url.port || "3306",
    args: ["--host", url.hostname, "--port", url.port || "3306", "--user", decodeURIComponent(url.username)],
    password: decodeURIComponent(url.password) };
}
export function client(program, args, db, stdio) {
  const proc = spawn(program, args, {env:{...process.env, MYSQL_PWD:db.password},stdio});
  const done = once(proc, "close").then(([code]) => {
    if (code !== 0) throw new Error("Database client exited unsuccessfully: " + code);
  });
  return {proc, done};
}
