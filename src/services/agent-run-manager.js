const { spawn } = require("node:child_process");

const agentRuns = new Map();
let currentAgentRunId = null;

function nowIso() {
  return new Date().toISOString();
}

function toRunSummary(run) {
  return {
    id: run.id,
    mode: "agent",
    status: run.status,
    environment: run.environment,
    pageTarget: run.pageTarget,
    instruction: run.instruction,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    exitCode: run.exitCode,
    summaryPath: `/artifacts/agent-runs/${run.id}/summary.json`,
    logText: run.logs.join("")
  };
}

function appendLog(run, chunk, source) {
  const text = String(chunk || "");
  if (!text) {
    return;
  }

  run.logs.push(`[${nowIso()}][${source}] ${text}`);
  if (run.logs.length > 2200) {
    run.logs.shift();
  }
}

function getNodeCommand() {
  return process.execPath || "node";
}

function createRun(payload) {
  const id = `agent-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const run = {
    id,
    status: "running",
    environment: payload.environment,
    pageTarget: payload.pageTarget || "/",
    instruction: payload.instruction || "",
    startedAt: nowIso(),
    endedAt: null,
    exitCode: null,
    logs: [],
    child: null
  };

  agentRuns.set(id, run);
  currentAgentRunId = id;
  return run;
}

function startAgentRun(payload) {
  if (currentAgentRunId) {
    const running = agentRuns.get(currentAgentRunId);
    if (running && running.status === "running") {
      throw new Error("An agent run is already in progress.");
    }
  }

  const run = createRun(payload);
  const child = spawn(getNodeCommand(), ["src/run-agent-loop.js", "--env", payload.environment, "--target", payload.pageTarget], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGENT_RUN_ID: run.id,
      AGENT_INSTRUCTION: payload.instruction || ""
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
    currentAgentRunId = null;
  });

  child.on("exit", (code, signal) => {
    appendLog(run, `exit code=${code} signal=${signal || ""}\n`, "system");
    run.exitCode = code;
    run.status = code === 0 ? "passed" : "failed";
    run.endedAt = nowIso();
    run.child = null;
    currentAgentRunId = null;
  });

  return toRunSummary(run);
}

function getAgentRun(runId) {
  const run = agentRuns.get(runId);
  if (!run) {
    return null;
  }
  return toRunSummary(run);
}

function getLatestAgentRun() {
  const allRuns = [...agentRuns.values()].sort((a, b) => {
    return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
  });
  if (allRuns.length === 0) {
    return null;
  }
  return toRunSummary(allRuns[0]);
}

function getRunningAgentRun() {
  if (!currentAgentRunId) {
    return null;
  }
  const run = agentRuns.get(currentAgentRunId);
  if (!run) {
    return null;
  }
  return toRunSummary(run);
}

function stopRunningAgentRun() {
  if (!currentAgentRunId) {
    return false;
  }

  const run = agentRuns.get(currentAgentRunId);
  if (!run || run.status !== "running" || !run.child || run.child.killed) {
    return false;
  }

  appendLog(run, "stopping agent run by signal SIGTERM\n", "system");
  run.child.kill("SIGTERM");
  return true;
}

module.exports = {
  startAgentRun,
  getAgentRun,
  getLatestAgentRun,
  getRunningAgentRun,
  stopRunningAgentRun
};
