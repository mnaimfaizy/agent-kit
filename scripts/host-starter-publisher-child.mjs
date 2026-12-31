// Runs `security publish-local` through the CLI's `main` with a publisher that
// only says when its signal is aborted, which the build's own never shows.

import { registerHooks } from "node:module";

const stand = `
export const PUBLISH_LOCAL_OPTIONS = {};
export async function runPublishLocal(options, { stdout, signal }) {
  stdout("running " + process.pid);
  const held = setInterval(() => {}, 1000);
  if (!signal.aborted) await new Promise((r) => signal.addEventListener("abort", r));
  clearInterval(held);
  stdout("aborted");
  return 0;
}`;
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "./security/local-publisher.mjs"
      ? { url: `data:text/javascript,${encodeURIComponent(stand)}`, shortCircuit: true }
      : next(specifier, context),
});

const { main } = await import("../cli/src/cli.mjs");
// A test that fails leaves no process behind.
setTimeout(() => process.exit(99), 60_000).unref();
process.exitCode = await main(["security", "publish-local"], {
  cwd: process.cwd(),
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
});
