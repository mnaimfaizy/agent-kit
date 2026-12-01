// The live suite's fixture Custom harness (ADR 0031): the pinned Codex CLI,
// installed from npm, with the settings the Codex adapter writes. A module,
// since the published package holds code alone under src/.

export default {
  display_name: "Codex CLI from npm",
  package: "@openai/codex",
  version: "0.172.0",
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
        text: '# Written by the agent-kit Launcher for this run.\nmodel_provider = "agent-kit"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\nweb_search = "disabled"\ncheck_for_update_on_startup = false\nproject_doc_max_bytes = 0\n\n[analytics]\nenabled = false\n\n[feedback]\nenabled = false\n\n[history]\npersistence = "none"\n\n[projects."/workspace"]\ntrust_level = "untrusted"\n\n[features]\napps = false\nbrowser_use = false\nbrowser_use_external = false\nbrowser_use_full_cdp_access = false\ncomputer_use = false\ndaemon_auto_start = false\nenable_request_compression = false\nhooks = false\nimage_generation = false\nin_app_browser = false\nplugin_sharing = false\nplugins = false\nremote_plugin = false\nshell_snapshot = false\nskill_mcp_dependency_install = false\ntool_suggest = false\nunbounded_connection_retries = false\nworkspace_dependencies = false\n\n[model_providers.agent-kit]\nname = "agent-kit"\nbase_url = "{proxy_url}/v1"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\nsupports_websockets = false\n\n[model_providers.agent-kit.capabilities]\nremote_compaction = "unsupported"\nexternal_web_access = false\n',
      },
    ],
    env: {
      CODEX_HOME: "/agent-kit/custom",
    },
  },
  checkout_config: [".codex", ".agents/plugins", ".agents/skills"],
  instruction_files: ["AGENTS.md", "AGENTS.override.md"],
};
