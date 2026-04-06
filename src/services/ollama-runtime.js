const { spawn } = require("node:child_process");

const DEFAULT_HEALTH_ENDPOINT = "/api/tags";
const logBuffer = [];
let managedProcess = null;
let bootAttempted = false;

function appendLog(line) {
  const text = String(line || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
  if (!text) {
    return;
  }

  logBuffer.push(`[${new Date().toISOString()}] ${text}`);
  if (logBuffer.length > 300) {
    logBuffer.shift();
  }
}

async function checkOllamaReady(baseUrl) {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}${DEFAULT_HEALTH_ENDPOINT}`;
  try {
    const response = await fetch(endpoint, { method: "GET" });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForReady(baseUrl, timeoutMs) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (await checkOllamaReady(baseUrl)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  return false;
}

function spawnOllamaServe(command) {
  if (managedProcess && !managedProcess.killed) {
    return managedProcess;
  }

  const child = spawn(command, ["serve"], {
    stdio: ["ignore", "pipe", "pipe"]
  });

  managedProcess = child;
  bootAttempted = true;
  appendLog(`spawned "${command} serve" pid=${child.pid}`);

  child.stdout.on("data", (chunk) => appendLog(`[stdout] ${String(chunk)}`));
  child.stderr.on("data", (chunk) => appendLog(`[stderr] ${String(chunk)}`));

  child.on("exit", (code, signal) => {
    appendLog(`ollama serve exited code=${code} signal=${signal || ""}`.trim());
    managedProcess = null;
  });

  child.on("error", (error) => {
    appendLog(`ollama process error: ${error.message}`);
  });

  return child;
}

async function ensureOllamaRunning(options) {
  const baseUrl = String(options?.baseUrl || "").trim();
  const command = String(options?.command || process.env.OLLAMA_CMD || "ollama").trim();
  const startupTimeoutMs = Number(options?.startupTimeoutMs || 45_000);

  if (!baseUrl) {
    throw new Error("Missing Ollama base URL.");
  }

  if (await checkOllamaReady(baseUrl)) {
    return {
      ready: true,
      managed: Boolean(managedProcess),
      bootAttempted
    };
  }

  if (!managedProcess) {
    spawnOllamaServe(command);
  }

  const ready = await waitForReady(baseUrl, startupTimeoutMs);
  if (!ready) {
    return {
      ready: false,
      managed: Boolean(managedProcess),
      bootAttempted,
      message: `Ollama did not become ready within ${startupTimeoutMs}ms.`
    };
  }

  return {
    ready: true,
    managed: Boolean(managedProcess),
    bootAttempted
  };
}

async function getOllamaRuntimeStatus(baseUrl) {
  const ready = await checkOllamaReady(baseUrl);
  return {
    ready,
    managedByApp: Boolean(managedProcess),
    pid: managedProcess?.pid || null,
    logsTail: logBuffer.slice(-20)
  };
}

function shutdownManagedOllama() {
  if (!managedProcess || managedProcess.killed) {
    return;
  }

  managedProcess.kill("SIGTERM");
}

module.exports = {
  ensureOllamaRunning,
  getOllamaRuntimeStatus,
  shutdownManagedOllama
};
