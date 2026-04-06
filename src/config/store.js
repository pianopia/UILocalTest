const fs = require("node:fs");
const path = require("node:path");

const SETTINGS_PATH = path.join(process.cwd(), "config", "runtime-settings.json");

const DEFAULT_SETTINGS = {
  defaultEnvironment: "local",
  ollama: {
    baseUrl: "http://127.0.0.1:11434",
    timeoutMs: 45000
  },
  environments: {
    local: {
      baseURL: "https://example.com",
      ollamaModel: "qwen3.5:9b"
    }
  }
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function ensureSettingsFile() {
  const dirPath = path.dirname(SETTINGS_PATH);
  fs.mkdirSync(dirPath, { recursive: true });

  if (!fs.existsSync(SETTINGS_PATH)) {
    fs.writeFileSync(SETTINGS_PATH, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`, "utf8");
  }
}

function normalizeEnvironment(name, envValue) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error(`Invalid environment name: ${name}`);
  }

  if (!envValue || typeof envValue !== "object") {
    throw new Error(`Environment "${name}" must be an object.`);
  }

  const baseURL = String(envValue.baseURL || "").trim();
  const ollamaModel = String(envValue.ollamaModel || "").trim();

  if (!baseURL) {
    throw new Error(`Environment "${name}" requires "baseURL".`);
  }

  if (!ollamaModel) {
    throw new Error(`Environment "${name}" requires "ollamaModel".`);
  }

  return {
    baseURL,
    ollamaModel
  };
}

function normalizeSettings(input) {
  const source = input && typeof input === "object" ? input : {};
  const normalized = clone(DEFAULT_SETTINGS);
  const sourceOllama = source.ollama && typeof source.ollama === "object" ? source.ollama : {};
  const sourceEnvs = source.environments && typeof source.environments === "object" ? source.environments : {};

  normalized.ollama = {
    baseUrl: String(sourceOllama.baseUrl || normalized.ollama.baseUrl).trim(),
    timeoutMs: Number(sourceOllama.timeoutMs || normalized.ollama.timeoutMs)
  };

  if (!normalized.ollama.baseUrl) {
    throw new Error('"ollama.baseUrl" is required.');
  }

  if (!Number.isFinite(normalized.ollama.timeoutMs) || normalized.ollama.timeoutMs <= 0) {
    throw new Error('"ollama.timeoutMs" must be a positive number.');
  }

  normalized.environments = {};
  for (const [envName, envConfig] of Object.entries(sourceEnvs)) {
    normalized.environments[envName] = normalizeEnvironment(envName, envConfig);
  }

  if (Object.keys(normalized.environments).length === 0) {
    normalized.environments = clone(DEFAULT_SETTINGS.environments);
  }

  const defaultEnvironment = String(source.defaultEnvironment || "").trim();
  normalized.defaultEnvironment = defaultEnvironment || Object.keys(normalized.environments)[0];

  if (!normalized.environments[normalized.defaultEnvironment]) {
    throw new Error(`defaultEnvironment "${normalized.defaultEnvironment}" is not defined in environments.`);
  }

  return normalized;
}

function loadRuntimeSettings() {
  ensureSettingsFile();
  return normalizeSettings(readJson(SETTINGS_PATH));
}

function saveRuntimeSettings(nextSettings) {
  const normalized = normalizeSettings(nextSettings);
  fs.writeFileSync(SETTINGS_PATH, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

function resolveEnvironment(settings, envName) {
  const target = envName || settings.defaultEnvironment;
  const envConfig = settings.environments[target];

  if (!envConfig) {
    throw new Error(`Unknown environment "${target}". Available: ${Object.keys(settings.environments).join(", ")}`);
  }

  return { envName: target, envConfig };
}

module.exports = {
  SETTINGS_PATH,
  loadRuntimeSettings,
  saveRuntimeSettings,
  resolveEnvironment
};
