const { spawn } = require("node:child_process");

const runs = new Map();
let currentRunId = null;

function nowIso() {
  return new Date().toISOString();
}

function toRunSummary(run) {
  return {
    id: run.id,
    status: run.status,
    environment: run.environment,
    pageTarget: run.pageTarget,
    pagePath: run.pageTarget,
    prompt: run.prompt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    exitCode: run.exitCode,
    reportPath: "/artifacts/report/html/index.html",
    junitPath: "/artifacts/report/junit.xml",
    logText: run.logs.join("")
  };
}

function appendLog(run, chunk, source) {
  const text = String(chunk || "");
  if (!text) {
    return;
  }

  run.logs.push(`[${nowIso()}][${source}] ${text}`);
  if (run.logs.length > 1200) {
    run.logs.shift();
  }
}

function getNodeCommand() {
  return process.execPath || "node";
}

function createRun(payload) {
  const id = `run-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const run = {
    id,
    status: "running",
    environment: payload.environment,
    pageTarget: payload.pageTarget || payload.pagePath || "/",
    prompt: payload.prompt || "",
    startedAt: nowIso(),
    endedAt: null,
    exitCode: null,
    logs: [],
    child: null
  };

  runs.set(id, run);
  currentRunId = id;
  return run;
}

function startPlaywrightRun(payload) {
  if (currentRunId) {
    const running = runs.get(currentRunId);
    if (running && running.status === "running") {
      throw new Error("A test run is already in progress.");
    }
  }

  const run = createRun(payload);
  const child = spawn(getNodeCommand(), ["src/run-tests.js", "--env", payload.environment], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TEST_ENV: payload.environment,
      TEST_TARGET: payload.pageTarget || payload.pagePath || "/",
      TEST_PATH: payload.pageTarget || payload.pagePath || "/",
      TEST_PROMPT: payload.prompt || ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  run.child = child;

  appendLog(run, `spawned pid=${child.pid}\n`, "system");

  child.stdout.on("data", (chunk) => appendLog(run, chunk, "stdout"));
  child.stderr.on("data", (chunk) => appendLog(run, chunk, "stderr"));

  child.on("error", (error) => {
    appendLog(run, `${error.message}\n`, "error");
    run.status = "failed";
    run.exitCode = -1;
    run.endedAt = nowIso();
    run.child = null;
    currentRunId = null;
  });

  child.on("exit", (code, signal) => {
    appendLog(run, `exit code=${code} signal=${signal || ""}\n`, "system");
    run.exitCode = code;
    run.status = code === 0 ? "passed" : "failed";
    run.endedAt = nowIso();
    run.child = null;
    currentRunId = null;
  });

  return toRunSummary(run);
}

function getRun(runId) {
  const run = runs.get(runId);
  if (!run) {
    return null;
  }

  return toRunSummary(run);
}

function getLatestRun() {
  const allRuns = [...runs.values()].sort((a, b) => {
    return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
  });
  if (allRuns.length === 0) {
    return null;
  }
  return toRunSummary(allRuns[0]);
}

function getRunningRun() {
  if (!currentRunId) {
    return null;
  }
  const run = runs.get(currentRunId);
  if (!run) {
    return null;
  }
  return toRunSummary(run);
}

function stopRunningRun() {
  if (!currentRunId) {
    return false;
  }

  const run = runs.get(currentRunId);
  if (!run || run.status !== "running" || !run.child || run.child.killed) {
    return false;
  }

  appendLog(run, "stopping run by signal SIGTERM\n", "system");
  run.child.kill("SIGTERM");
  return true;
}

module.exports = {
  startPlaywrightRun,
  getRun,
  getLatestRun,
  getRunningRun,
  stopRunningRun
};
