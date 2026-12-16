import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { clientBoundary } from "./scripts/lint/client-boundary.mjs";
import { safeLog } from "./scripts/lint/safe-log.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { crm: { rules: { "client-boundary": clientBoundary, "safe-log": safeLog } } },
    rules: { "crm/client-boundary": "error" },
  },
  {
    files: ["src/lib/**/*.ts", "src/app/api/**/*.ts"],
    ignores: ["src/lib/safe-log.ts"],
    rules: { "crm/safe-log": "error" },
  },
  {
    rules: {
      // Existing pages intentionally fetch data from effects and update state
      // after async responses. Keep this disabled until those flows move to a
      // query/cache layer or server components.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/preserve-manual-memoization": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".local/**", // Private database snapshots and operator working files.
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
