// The one token-env helper of the runtime publish scripts, and the two
// copies the CLI keeps because .github/agent-runtime/ imports nothing from it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { gitEnvironment } from "../cli/src/factory/security/publish.mjs";
import { gitPushEnv } from "../cli/src/factory/run/gh.mjs";
import { tokenEnv } from "../.github/agent-runtime/implement-publish.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = "https://github.com";
const TOKEN = "ghs_example-token";
const CONFIG = /^GIT_CONFIG_/;

const configOf = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => CONFIG.test(k)));

describe("tokenEnv", () => {
  it("hands the token to one git command as an extra header", () => {
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    assert.deepEqual(tokenEnv(TOKEN, { GITHUB_SERVER_URL: SERVER }), {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `http.${SERVER}/.extraheader`,
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    });
  });

  it("is empty with no token", () => {
    assert.deepEqual(tokenEnv("", { GITHUB_SERVER_URL: SERVER }), {});
    assert.deepEqual(tokenEnv(undefined, { GITHUB_SERVER_URL: SERVER }), {});
  });

  it("reads GH_TOKEN and GITHUB_SERVER_URL from the process when given neither", () => {
    const saved = [process.env.GH_TOKEN, process.env.GITHUB_SERVER_URL];
    process.env.GH_TOKEN = TOKEN;
    process.env.GITHUB_SERVER_URL = SERVER;
    try {
      assert.deepEqual(tokenEnv(), tokenEnv(TOKEN, { GITHUB_SERVER_URL: SERVER }));
    } finally {
      [process.env.GH_TOKEN, process.env.GITHUB_SERVER_URL] = saved;
      for (const [name, value] of [
        ["GH_TOKEN", saved[0]],
        ["GITHUB_SERVER_URL", saved[1]],
      ]) {
        if (value === undefined) delete process.env[name];
      }
    }
  });
});

describe("the CLI copies of the token env", () => {
  const helper = tokenEnv(TOKEN, { GITHUB_SERVER_URL: SERVER });

  it("security/publish.mjs's gitEnvironment sets the same git config", () => {
    const env = gitEnvironment({ APP_TOKEN: TOKEN, GITHUB_SERVER_URL: SERVER }, { push: true });
    assert.deepEqual(configOf(env), helper);
  });

  it("run/gh.mjs's gitPushEnv sets the same git config", () => {
    assert.deepEqual(configOf(gitPushEnv(TOKEN)), helper);
  });
});

describe("the runtime publish scripts", () => {
  const scripts = [
    "implement-publish",
    "security-push",
    "resolve-conflicts-publish",
    "review-response-publish",
  ];
  const source = (name) => readFileSync(join(ROOT, ".github/agent-runtime", `${name}.mjs`), "utf8");

  it("build no git auth header of their own", () => {
    for (const name of scripts.filter((n) => n !== "implement-publish")) {
      assert.doesNotMatch(source(name), /extraheader/, name);
    }
    assert.equal(source("implement-publish").match(/extraheader/g).length, 1);
  });

  it("import nothing from the CLI", () => {
    for (const name of scripts) assert.doesNotMatch(source(name), /from "[^"]*\bcli\//, name);
  });
});
