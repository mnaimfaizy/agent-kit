const KEYS = ["test_command", "setup_commands", "setup_registries", "setup_paths"];

/** Read optional resolve settings from a parsed Factory config. */
export function resolveConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { error: "the Factory config must be an object" };
  }
  if (!Object.hasOwn(config, "resolve")) return { settings: {} };

  const settings = config.resolve;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return { error: "resolve must be an object" };
  }
  for (const [key, value] of Object.entries(settings)) {
    if (!KEYS.includes(key)) return { error: `resolve.${key} is not a resolve setting` };
    if (typeof value !== "string" || value.includes("\0")) {
      return { error: `resolve.${key} must be a string without NUL characters` };
    }
  }
  return { settings };
}
