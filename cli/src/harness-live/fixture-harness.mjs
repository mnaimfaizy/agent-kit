// The live suite's fixture Custom harness (ADR 0031): Codex CLI installed
// from npm, as a Consumer's file would have it. Its version, config.toml and
// checkout lists come from the Codex adapter, so a pin bump moves them; the
// rest of the file is written here. A module, since the published package
// holds code alone under src/.

import { codex } from "../harness/codex.mjs";

const adapter = codex({ proxyUrl: "{proxy_url}" });

export default {
  display_name: "Codex CLI from npm",
  package: "@openai/codex",
  version: adapter.identity.version,
  profile: "openai",
  default_model: "gpt-6.2-sol",
  effort_values: ["low", "medium", "high"],
  launch: {
    argv: [
      "codex",
      "exec",
      "--json",
      "--strict-config",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-rules",
      "--dangerously-bypass-approvals-and-sandbox",
      ["--model", "{model}"],
      ["--config", 'model_reasoning_effort="{effort}"'],
      "-",
    ],
    stdin: "{brief}",
    files: [
      {
        path: "/agent-kit/custom/config.toml",
        text: adapter.launch.files[0].text,
      },
    ],
    env: {
      CODEX_HOME: "/agent-kit/custom",
    },
  },
  checkout_config: adapter.checkoutConfig,
  instruction_files: adapter.instructionFiles,
};
