// Node collector only. Resolve the server marker like Next's server compiler.
// Do not change browser builds, global conditions, or other packages' lookups.
import { registerHooks } from "node:module";
const library = new URL("../src/lib/",import.meta.url).href;
registerHooks({
  resolve(name, context, next) {
    return next(name === "server-only" && context.parentURL?.startsWith(library)
      ? "next/dist/compiled/server-only/empty.js" : name, context);
  },
});
