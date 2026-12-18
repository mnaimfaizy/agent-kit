#!/usr/bin/env node

import { assertDisposable, liveEnabled, LIVE_SWITCH } from "./ci-recovery-replay.mjs";

if (!liveEnabled()) {
  console.log(`skipped: set ${LIVE_SWITCH}=1 to rehearse against a disposable Consumer`);
  process.exit(0);
}

const [repository, branch, defaultBranch] = process.argv.slice(2);
try {
  assertDisposable({
    repository,
    branch,
    defaultBranch,
    disposable: process.env.CONSUMER_DISPOSABLE === "yes",
  });
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
console.log(`ready: rehearse the steps in docs/design/ci-recovery.md on ${repository}@${branch}`);
