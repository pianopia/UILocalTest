const path = require("node:path");
const express = require("express");
const { loadRuntimeSettings, saveRuntimeSettings } = require("./config/store");
const { ensureOllamaRunning, getOllamaRuntimeStatus, shutdownManagedOllama } = require("./services/ollama-runtime");
const { startPlaywrightRun, getRun, getLatestRun, getRunningRun, stopRunningRun } = require("./services/test-run-manager");
const {
  startAgentRun,
  getAgentRun,
  getLatestAgentRun,
  getRunningAgentRun,
  stopRunningAgentRun
} = require("./services/agent-run-manager");

const app = express();
const port = Number(process.env.PORT || 3100);
const publicDir = path.resolve(__dirname, "../public");
const artifactsDir = path.resolve(__dirname, "../artifacts");

app.use(express.json({ limit: "1mb" }));

function normalizePageTarget(input) {
  const raw = String(input || "").trim();
  if (!raw) {
    return "/";
  }

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      return parsed.toString();
    } catch {
      return "/";
    }
  }

  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/.test(raw)) {
    try {
      return new URL(`https://${raw}`).toString();
    } catch {
      // Fall through to path handling.
    }
  }

  return raw.startsWith("/") ? raw : `/${raw}`;
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/settings", (_req, res) => {
  const settings = loadRuntimeSettings();
  res.json(settings);
});

app.post("/api/settings", (req, res) => {
  try {
    const saved = saveRuntimeSettings(req.body);
    res.json(saved);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

app.get("/api/runtime", async (_req, res) => {
  try {
    const settings = loadRuntimeSettings();
    const ollama = await getOllamaRuntimeStatus(settings.ollama.baseUrl);
    const runningRun = getRunningRun();
    const latestRun = getLatestRun();
    const runningAgentRun = getRunningAgentRun();
    const latestAgentRun = getLatestAgentRun();

    res.json({
      ollama,
      runningRun,
      latestRun,
      runningAgentRun,
      latestAgentRun
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

app.post("/api/test-runs", async (req, res) => {
  try {
    const settings = loadRuntimeSettings();
    const environment = String(req.body?.environment || settings.defaultEnvironment).trim();
    const prompt = String(req.body?.prompt || "").trim();
    const pageTarget = normalizePageTarget(req.body?.pageTarget || req.body?.pagePath);

    if (getRunningAgentRun()) {
      res.status(409).json({
        error: "Agent run is in progress. Wait for it to finish before starting a normal test run."
      });
      return;
    }

    if (!settings.environments[environment]) {
      res.status(400).json({ error: `Unknown environment "${environment}"` });
      return;
    }

    const ollamaBoot = await ensureOllamaRunning({
      baseUrl: settings.ollama.baseUrl
    });

    if (!ollamaBoot.ready) {
      res.status(503).json({
        error: "Ollama is not ready.",
        details: ollamaBoot.message || null
      });
      return;
    }

    const run = startPlaywrightRun({
      environment,
      pageTarget,
      prompt
    });
    res.status(201).json(run);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

app.post("/api/agent-runs", async (req, res) => {
  try {
    const settings = loadRuntimeSettings();
    const environment = String(req.body?.environment || settings.defaultEnvironment).trim();
    const instruction = String(req.body?.prompt || req.body?.instruction || "").trim();
    const pageTarget = normalizePageTarget(req.body?.pageTarget || req.body?.pagePath);

    if (!settings.environments[environment]) {
      res.status(400).json({ error: `Unknown environment "${environment}"` });
      return;
    }

    if (!instruction) {
      res.status(400).json({ error: "instruction is required." });
      return;
    }

    if (getRunningRun()) {
      res.status(409).json({
        error: "Normal test run is in progress. Wait for it to finish before starting an agent run."
      });
      return;
    }

    const ollamaBoot = await ensureOllamaRunning({
      baseUrl: settings.ollama.baseUrl
    });

    if (!ollamaBoot.ready) {
      res.status(503).json({
        error: "Ollama is not ready.",
        details: ollamaBoot.message || null
      });
      return;
    }

    const run = startAgentRun({
      environment,
      pageTarget,
      instruction
    });

    res.status(201).json(run);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

app.get("/api/agent-runs/latest", (_req, res) => {
  const run = getLatestAgentRun();
  if (!run) {
    res.status(404).json({ error: "No agent run found." });
    return;
  }
  res.json(run);
});

app.get("/api/agent-runs/:id", (req, res) => {
  const run = getAgentRun(req.params.id);
  if (!run) {
    res.status(404).json({ error: "Agent run not found." });
    return;
  }
  res.json(run);
});

app.get("/api/test-runs/latest", (_req, res) => {
  const run = getLatestRun();
  if (!run) {
    res.status(404).json({ error: "No run found." });
    return;
  }
  res.json(run);
});

app.get("/api/test-runs/:id", (req, res) => {
  const run = getRun(req.params.id);
  if (!run) {
    res.status(404).json({ error: "Run not found." });
    return;
  }
  res.json(run);
});

app.use("/artifacts", express.static(artifactsDir));
app.use(express.static(publicDir));

app.get("*", (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

app.listen(port, () => {
  console.log(`UI Test Console: http://localhost:${port}`);
});

async function bootOllamaOnStartup() {
  try {
    const settings = loadRuntimeSettings();
    const result = await ensureOllamaRunning({
      baseUrl: settings.ollama.baseUrl
    });

    if (result.ready) {
      console.log("Ollama ready.");
    } else {
      console.warn(`Ollama not ready: ${result.message || "unknown error"}`);
    }
  } catch (error) {
    console.warn(`Ollama boot failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

bootOllamaOnStartup();

process.on("SIGINT", () => {
  stopRunningRun();
  stopRunningAgentRun();
  shutdownManagedOllama();
  process.exit(0);
});

process.on("SIGTERM", () => {
  stopRunningRun();
  stopRunningAgentRun();
  shutdownManagedOllama();
  process.exit(0);
});
