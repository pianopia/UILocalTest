const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("@playwright/test");
const { loadRuntimeSettings, resolveEnvironment } = require("./config/store");

const MAX_STEPS = Number(process.env.AGENT_MAX_STEPS || 8);
const ACTION_LIMIT = 3;
const OLLAMA_PLAN_RETRY = Math.max(0, Number(process.env.AGENT_PLAN_RETRY || 1));
const ACTION_TIMEOUT_MS = 12_000;
const STEP_PLAN_ATTEMPTS = Math.max(1, Number(process.env.AGENT_REPLAN_ATTEMPTS || 2));

function parseArgs(argv) {
  let requestedEnv = process.env.TEST_ENV || "";
  let requestedTarget = process.env.TEST_TARGET || process.env.TEST_PATH || "/";

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];

    if (token === "--env" && argv[i + 1]) {
      requestedEnv = argv[i + 1];
      i += 1;
      continue;
    }

    if (token.startsWith("--env=")) {
      requestedEnv = token.slice("--env=".length);
      continue;
    }

    if (token === "--target" && argv[i + 1]) {
      requestedTarget = argv[i + 1];
      i += 1;
      continue;
    }

    if (token.startsWith("--target=")) {
      requestedTarget = token.slice("--target=".length);
      continue;
    }
  }

  return { requestedEnv, requestedTarget };
}

function safeJsonParse(rawText) {
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

function extractJsonObject(rawText) {
  const parsed = safeJsonParse(rawText);
  if (parsed && typeof parsed === "object") {
    return parsed;
  }

  const match = String(rawText || "").match(/\{[\s\S]*\}/);
  if (!match) {
    return null;
  }
  return safeJsonParse(match[0]);
}

function normalizeTarget(target, baseURL) {
  const raw = String(target || "").trim() || "/";
  if (/^https?:\/\//i.test(raw)) {
    return raw;
  }
  return new URL(raw, baseURL).toString();
}

function logLine(message) {
  console.log(`[agent] ${message}`);
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function captureStep(page, runDir, stepNo, stage) {
  const filePath = path.join(runDir, `step-${String(stepNo).padStart(2, "0")}-${stage}.png`);
  await page.screenshot({ path: filePath, fullPage: true });
  return filePath;
}

async function collectObservation(page) {
  const title = await page.title().catch(() => "");
  const bodyText = await page.locator("body").innerText().catch(() => "");

  const { interactives, uiState } = await page.evaluate(() => {
    function isActuallyVisible(node) {
      const el = node;
      if (!el || !(el instanceof HTMLElement)) {
        return false;
      }
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
        return false;
      }
      if (style.pointerEvents === "none") {
        return false;
      }
      if (el.getAttribute("aria-hidden") === "true") {
        return false;
      }
      return rect.width > 0 && rect.height > 0;
    }

    const nodes = Array.from(document.querySelectorAll("a, button, input, textarea, select, [role='button']"));
    const visibleNodes = nodes.filter((node) => isActuallyVisible(node));

    const interactives = visibleNodes.slice(0, 25).map((el) => {
      const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || "",
        name: el.getAttribute("name") || "",
        type: el.getAttribute("type") || "",
        ariaLabel: el.getAttribute("aria-label") || "",
        placeholder: el.getAttribute("placeholder") || "",
        href: el.getAttribute("href") || "",
        text: text.slice(0, 80)
      };
    });

    const visibleEmailInputs = Array.from(document.querySelectorAll("input[type='email'], input[autocomplete='username']")).filter(
      (el) => isActuallyVisible(el)
    );
    const visiblePasswordInputs = Array.from(document.querySelectorAll("input[type='password']")).filter((el) =>
      isActuallyVisible(el)
    );
    const visibleLoginButtons = Array.from(document.querySelectorAll("button, input[type='submit'], a")).filter((el) => {
      if (!isActuallyVisible(el)) {
        return false;
      }
      const text = (el.textContent || el.getAttribute("value") || "").replace(/\s+/g, " ").trim();
      return /ログイン|sign[\s-]?in/i.test(text);
    });
    const visibleDialogCount = Array.from(document.querySelectorAll("[role='dialog'], [aria-modal='true']")).filter((el) =>
      isActuallyVisible(el)
    ).length;

    return {
      interactives,
      uiState: {
        hasVisibleEmailInput: visibleEmailInputs.length > 0,
        hasVisiblePasswordInput: visiblePasswordInputs.length > 0,
        hasVisibleLoginButton: visibleLoginButtons.length > 0,
        visibleDialogCount
      }
    };
  });

  return {
    url: page.url(),
    title: String(title || ""),
    visibleText: String(bodyText || "").replace(/\s+/g, " ").trim().slice(0, 2400),
    interactives,
    uiState
  };
}

function buildAgentPrompt({ instruction, observation, history, stepNo, maxSteps }) {
  return [
    "You are a browser-testing agent.",
    "Goal: satisfy the user instruction by navigating/interacting with the page.",
    "Return only strict JSON and nothing else.",
    "",
    "JSON schema:",
    '{"status":"continue|done|fail","reason":"short reason","actions":[{"type":"goto|click|fill|press|wait","selector":"playwright selector","text":"string","key":"Enter","url":"https://...","ms":1000}]}',
    "",
    `Rules:`,
    `- Maximum ${ACTION_LIMIT} actions per step.`,
    "- For click/fill/press, use Playwright selectors (text=..., role=..., css=..., xpath=...).",
    "- Do not use jQuery-style :contains().",
    "- Prefer robust selectors, for example: text=ログイン, role=button[name=\"ログイン\"], input[name=\"email\"].",
    "- Use status 'done' with empty actions when goal is achieved.",
    "- Use status 'fail' with empty actions when impossible.",
    "- Avoid destructive actions unrelated to instruction.",
    "",
    `step=${stepNo}/${maxSteps}`,
    `instruction=${JSON.stringify(instruction)}`,
    `history=${JSON.stringify(history.slice(-6))}`,
    `observation=${JSON.stringify(observation)}`
  ].join("\n");
}

async function askOllamaForPlan({ model, baseUrl, timeoutMs, instruction, observation, history, stepNo, maxSteps }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/api/chat`;

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0.1 },
        messages: [
          { role: "system", content: "You are a reliable test automation planner that outputs JSON only." },
          {
            role: "user",
            content: buildAgentPrompt({ instruction, observation, history, stepNo, maxSteps })
          }
        ]
      }),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(`Ollama request failed: ${response.status} ${response.statusText} ${bodyText}`);
  }

  const payload = await response.json();
  const rawContent = String(payload?.message?.content || payload?.response || "");
  const parsed = extractJsonObject(rawContent);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid planner response: ${rawContent}`);
  }

  const status = ["continue", "done", "fail"].includes(parsed.status) ? parsed.status : "continue";
  const reason = String(parsed.reason || "");
  const actions = Array.isArray(parsed.actions) ? parsed.actions.slice(0, ACTION_LIMIT) : [];
  return { status, reason, actions, raw: rawContent };
}

function isAbortError(error) {
  if (!error) {
    return false;
  }

  const name = String(error.name || "");
  const message = String(error.message || "");
  return name === "AbortError" || /abort/i.test(message);
}

async function askOllamaForPlanWithRetry(payload) {
  const maxAttempts = OLLAMA_PLAN_RETRY + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await askOllamaForPlan(payload);
    } catch (error) {
      const retryable = isAbortError(error);
      const isLastAttempt = attempt >= maxAttempts;
      if (retryable && !isLastAttempt) {
        logLine(`planner timeout on attempt ${attempt}/${maxAttempts}, retrying...`);
        await new Promise((resolve) => setTimeout(resolve, 900));
        continue;
      }

      if (retryable) {
        // Keep the run alive even if the planner times out.
        return {
          status: "continue",
          reason: `planner timeout after ${payload.timeoutMs}ms; fallback wait action`,
          actions: [{ type: "wait", ms: 1500 }],
          raw: ""
        };
      }
      throw error;
    }
  }

  throw new Error("Failed to obtain an agent plan.");
}

function actionDescription(action) {
  const type = String(action?.type || "");
  if (type === "goto") return `goto ${action.url || ""}`;
  if (type === "click") return `click ${action.selector || ""}`;
  if (type === "fill") return `fill ${action.selector || ""}`;
  if (type === "press") return `press ${action.selector || ""} key=${action.key || "Enter"}`;
  if (type === "wait") return `wait ${action.ms || 1000}ms`;
  return `unknown:${type}`;
}

function parseContainsSelector(selector) {
  const raw = String(selector || "").trim();
  const match = raw.match(/^([a-zA-Z][a-zA-Z0-9_-]*)?\s*:contains\((['"])([\s\S]*?)\2\)$/);
  if (!match) {
    return null;
  }

  const tag = match[1] || "*";
  const text = String(match[3] || "").trim();
  if (!text) {
    return null;
  }

  return { tag, text };
}

async function pickFirstVisible(locator, options = {}) {
  const requireEnabled = options.requireEnabled === true;
  const count = await locator.count().catch(() => 0);
  if (count === 0) {
    return null;
  }

  for (let i = 0; i < count; i += 1) {
    const candidate = locator.nth(i);
    const visible = await candidate.isVisible().catch(() => false);
    if (!visible) {
      continue;
    }

    if (requireEnabled) {
      const enabled = await candidate.isEnabled().catch(() => false);
      if (!enabled) {
        continue;
      }
    }

    return candidate;
  }

  return null;
}

async function resolveLocator(page, selector, actionType = "click") {
  const raw = String(selector || "").trim();
  if (!raw) {
    throw new Error("selector is empty");
  }

  const contains = parseContainsSelector(raw);
  if (contains) {
    const byContains = page.locator(contains.tag).filter({ hasText: contains.text });
    const visible = await pickFirstVisible(byContains, { requireEnabled: actionType !== "fill" });
    return visible || byContains.first();
  }

  if (raw.startsWith("//")) {
    const byXpath = page.locator(`xpath=${raw}`);
    const visible = await pickFirstVisible(byXpath, { requireEnabled: actionType !== "fill" });
    return visible || byXpath.first();
  }

  if (raw.startsWith("text=")) {
    const textQuery = String(raw.slice("text=".length)).trim();
    const quoted = JSON.stringify(textQuery);
    const candidates = [];

    if (actionType === "click") {
      candidates.push(page.locator(`[role='dialog'] button[type='submit']:has-text(${quoted})`));
      candidates.push(page.locator(`[aria-modal='true'] button[type='submit']:has-text(${quoted})`));
      candidates.push(page.locator(`[role='dialog'] button:has-text(${quoted})`));
      candidates.push(page.locator(`[aria-modal='true'] button:has-text(${quoted})`));
      candidates.push(page.locator(`button:has-text(${quoted})`));
      candidates.push(page.locator(`a:has-text(${quoted})`));
    }

    candidates.push(page.getByRole("button", { name: textQuery, exact: false }));
    candidates.push(page.getByText(textQuery, { exact: false }));

    for (const candidate of candidates) {
      const visible = await pickFirstVisible(candidate, { requireEnabled: actionType !== "fill" });
      if (visible) {
        return visible;
      }
    }

    return candidates[candidates.length - 1].first();
  }

  const rawLocator = page.locator(raw);
  const visible = await pickFirstVisible(rawLocator, { requireEnabled: actionType !== "fill" });
  return visible || rawLocator.first();
}

function isPointerInterceptionError(error) {
  const message = String(error instanceof Error ? error.message : error || "");
  return /intercepts pointer events|other element would receive the click/i.test(message);
}

async function isVisible(locator) {
  try {
    return await locator.isVisible();
  } catch {
    return false;
  }
}

async function clickIfVisible(locator) {
  if (!(await isVisible(locator))) {
    return false;
  }

  await locator.click({ timeout: 2_000 });
  return true;
}

async function dismissBlockingOverlay(page) {
  const directCloseSelectors = [
    "[role='dialog'] button:has-text('閉じる')",
    "[role='dialog'] button:has-text('閉じ')",
    "[role='dialog'] button:has-text('スキップ')",
    "[role='dialog'] button:has-text('Skip')",
    "[role='dialog'] button:has-text('後で')",
    "[role='dialog'] button:has-text('×')",
    "[role='dialog'] button:has-text('✕')",
    "[aria-modal='true'] button:has-text('閉じる')",
    "[aria-modal='true'] button:has-text('Skip')",
    "[aria-label*='close' i]",
    "[data-testid*='close' i]"
  ];

  for (const selector of directCloseSelectors) {
    try {
      const done = await clickIfVisible(page.locator(selector).first());
      if (done) {
        return true;
      }
    } catch {
      // Continue to next selector.
    }
  }

  try {
    await page.keyboard.press("Escape");
  } catch {
    // Ignore.
  }

  const overlay = page.locator(".fixed.inset-0, [role='dialog'], [aria-modal='true']").first();
  if (await isVisible(overlay)) {
    // Last resort: click backdrop edge.
    try {
      await overlay.click({ position: { x: 8, y: 8 }, timeout: 2_000 });
      return true;
    } catch {
      // Ignore.
    }
  }

  return false;
}

async function getLocatorMeta(locator) {
  try {
    return await locator.evaluate((el) => {
      return {
        tag: String(el.tagName || "").toLowerCase(),
        type: String(el.getAttribute("type") || "").toLowerCase(),
        role: String(el.getAttribute("role") || "").toLowerCase(),
        text: String(el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120)
      };
    });
  } catch {
    return {
      tag: "",
      type: "",
      role: "",
      text: ""
    };
  }
}

async function getVisibleInvalidInput(page) {
  return page.evaluate(() => {
    function isVisible(el) {
      if (!(el instanceof HTMLElement)) {
        return false;
      }
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      if (rect.width <= 0 || rect.height <= 0) {
        return false;
      }
      return true;
    }

    const fields = Array.from(document.querySelectorAll("input, textarea, select"));
    const invalid = fields.find((field) => {
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) {
        return false;
      }
      return isVisible(field) && typeof field.checkValidity === "function" && !field.checkValidity();
    });

    if (!invalid) {
      return null;
    }

    const labelFromElement = invalid.closest("label");
    const labelFromFor = invalid.id ? document.querySelector(`label[for='${invalid.id}']`) : null;
    const label = labelFromElement || labelFromFor;

    return {
      tag: invalid.tagName.toLowerCase(),
      type: String(invalid.getAttribute("type") || "").toLowerCase(),
      name: String(invalid.getAttribute("name") || ""),
      id: String(invalid.id || ""),
      label: String(label?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80),
      validationMessage: String(invalid.validationMessage || "").trim()
    };
  });
}

function isLoginRelated(text) {
  return /ログイン|sign[\s-]?in/i.test(String(text || ""));
}

async function executeAction(page, action) {
  const type = String(action?.type || "").trim();
  if (!type) {
    return { ok: false, message: "missing action type" };
  }

  try {
    if (type === "goto") {
      const url = String(action.url || "").trim();
      if (!url) return { ok: false, message: "goto action missing url" };
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
      return { ok: true, message: "navigated" };
    }

    if (type === "click") {
      const selector = String(action.selector || "").trim();
      if (!selector) return { ok: false, message: "click action missing selector" };
      const target = await resolveLocator(page, selector, "click");
      const targetMeta = await getLocatorMeta(target);
      const isSubmitLike = targetMeta.type === "submit" || (targetMeta.tag === "button" && isLoginRelated(targetMeta.text));
      const isLoginAction = isLoginRelated(selector) || isLoginRelated(targetMeta.text);
      try {
        await target.click({ timeout: ACTION_TIMEOUT_MS });
        if (isSubmitLike || isLoginAction) {
          await page.waitForTimeout(350);
          const invalid = await getVisibleInvalidInput(page);
          if (invalid) {
            const fieldLabel = invalid.label || invalid.name || invalid.id || invalid.type || invalid.tag;
            return {
              ok: false,
              message: `form validation failed on "${fieldLabel}": ${invalid.validationMessage || "invalid value"}`
            };
          }
        }
        return { ok: true, message: "clicked" };
      } catch (error) {
        if (!isPointerInterceptionError(error)) {
          throw error;
        }

        logLine("click intercepted by overlay; trying to dismiss overlay and retry.");
        await dismissBlockingOverlay(page);

        try {
          await (await resolveLocator(page, selector, "click")).click({ timeout: ACTION_TIMEOUT_MS });
          return { ok: true, message: "clicked after overlay dismissal" };
        } catch (retryError) {
          if (!isPointerInterceptionError(retryError)) {
            throw retryError;
          }

          // Last resort for pages that intentionally keep overlays but still allow progression.
          await (await resolveLocator(page, selector, "click")).click({ timeout: 3_000, force: true });
          return { ok: true, message: "clicked with force after interception" };
        }
      }
    }

    if (type === "fill") {
      const selector = String(action.selector || "").trim();
      const text = String(action.text || "");
      if (!selector) return { ok: false, message: "fill action missing selector" };
      const target = await resolveLocator(page, selector, "fill");
      await target.fill(text, { timeout: ACTION_TIMEOUT_MS });
      const meta = await getLocatorMeta(target);
      if (meta.type === "email" && text && !text.includes("@")) {
        return { ok: true, message: "filled (warning: value does not look like an email address)" };
      }
      return { ok: true, message: "filled" };
    }

    if (type === "press") {
      const selector = String(action.selector || "").trim();
      const key = String(action.key || "Enter");
      if (!selector) return { ok: false, message: "press action missing selector" };
      await (await resolveLocator(page, selector, "press")).press(key, { timeout: ACTION_TIMEOUT_MS });
      return { ok: true, message: `pressed ${key}` };
    }

    if (type === "wait") {
      const ms = Math.max(100, Math.min(10_000, Number(action.ms || 1000)));
      await page.waitForTimeout(ms);
      return { ok: true, message: `waited ${ms}ms` };
    }

    return { ok: false, message: `unsupported action type: ${type}` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

async function runAgentLoop() {
  const { requestedEnv, requestedTarget } = parseArgs(process.argv.slice(2));
  const settings = loadRuntimeSettings();
  const { envName, envConfig } = resolveEnvironment(settings, requestedEnv || settings.defaultEnvironment);
  const runId = String(process.env.AGENT_RUN_ID || `agent-${Date.now()}`);
  const instruction = String(process.env.AGENT_INSTRUCTION || "").trim();
  const targetUrl = normalizeTarget(requestedTarget, envConfig.baseURL);
  const runDir = path.join(process.cwd(), "artifacts", "agent-runs", runId);
  const history = [];

  if (!instruction) {
    throw new Error("AGENT_INSTRUCTION is empty.");
  }

  await ensureDir(runDir);
  logLine(`runId=${runId}`);
  logLine(`environment=${envName}`);
  logLine(`baseURL=${envConfig.baseURL}`);
  logLine(`target=${targetUrl}`);
  logLine(`model=${envConfig.ollamaModel}`);

  const browser = await chromium.launch({ headless: process.env.HEADLESS !== "false" });
  const context = await browser.newContext();
  const page = await context.newPage();

  let finalStatus = "failed";
  let finalReason = "Agent loop ended unexpectedly.";
  let terminalReached = false;

  try {
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await captureStep(page, runDir, 0, "initial");

    for (let stepNo = 1; stepNo <= MAX_STEPS; stepNo += 1) {
      for (let attemptNo = 1; attemptNo <= STEP_PLAN_ATTEMPTS; attemptNo += 1) {
        const attemptLabel = `step-${pad2(stepNo)}-attempt-${pad2(attemptNo)}`;
        const observation = await collectObservation(page);
        await writeJson(path.join(runDir, `${attemptLabel}-observation.json`), observation);

        const plan = await askOllamaForPlanWithRetry({
          model: envConfig.ollamaModel,
          baseUrl: settings.ollama.baseUrl,
          timeoutMs: settings.ollama.timeoutMs,
          instruction,
          observation,
          history,
          stepNo,
          maxSteps: MAX_STEPS
        });

        logLine(`step ${stepNo}.${attemptNo} status=${plan.status} reason=${plan.reason}`);
        await writeJson(path.join(runDir, `${attemptLabel}-plan.json`), plan);

        if (plan.status === "done") {
          history.push({
            stepNo,
            attemptNo,
            status: plan.status,
            reason: plan.reason,
            actions: plan.actions,
            actionResults: []
          });
          finalStatus = "passed";
          finalReason = plan.reason || "Instruction satisfied.";
          terminalReached = true;
          await captureStep(page, runDir, stepNo, `attempt-${pad2(attemptNo)}-done`);
          break;
        }

        if (plan.status === "fail") {
          history.push({
            stepNo,
            attemptNo,
            status: plan.status,
            reason: plan.reason,
            actions: plan.actions,
            actionResults: []
          });
          finalStatus = "failed";
          finalReason = plan.reason || "Model determined task cannot be completed.";
          terminalReached = true;
          await captureStep(page, runDir, stepNo, `attempt-${pad2(attemptNo)}-fail`);
          break;
        }

        const actionResults = [];
        if (plan.actions.length === 0) {
          const fallback = await executeAction(page, { type: "wait", ms: 1000 });
          actionResults.push({
            action: { type: "wait", ms: 1000 },
            ...fallback
          });
        } else {
          for (const action of plan.actions) {
            logLine(`step ${stepNo}.${attemptNo} action=${actionDescription(action)}`);
            const result = await executeAction(page, action);
            actionResults.push({ action, ...result });
            logLine(`step ${stepNo}.${attemptNo} action result ok=${result.ok} message=${result.message}`);
          }
        }

        const hasFailure = actionResults.some((result) => result.ok === false);

        history.push({
          stepNo,
          attemptNo,
          status: plan.status,
          reason: plan.reason,
          actions: plan.actions,
          actionResults
        });

        await writeJson(path.join(runDir, `${attemptLabel}-actions.json`), actionResults);
        await captureStep(page, runDir, stepNo, `attempt-${pad2(attemptNo)}-after`);

        if (hasFailure && attemptNo < STEP_PLAN_ATTEMPTS) {
          logLine(
            `step ${stepNo} had failed actions; re-observing DOM and replanning (attempt ${attemptNo + 1}/${STEP_PLAN_ATTEMPTS}).`
          );
          continue;
        }

        break;
      }

      if (terminalReached) {
        break;
      }
    }

    if (finalStatus === "failed" && finalReason === "Agent loop ended unexpectedly.") {
      finalReason = `Reached max steps (${MAX_STEPS}) without done/fail.`;
    }
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  const summary = {
    runId,
    environment: envName,
    targetUrl,
    instruction,
    status: finalStatus,
    reason: finalReason,
    steps: history.length,
    history
  };

  await writeJson(path.join(runDir, "summary.json"), summary);
  logLine(`final status=${finalStatus} reason=${finalReason}`);

  if (finalStatus !== "passed") {
    process.exit(1);
    return;
  }

  process.exit(0);
}

runAgentLoop().catch(async (error) => {
  const runId = String(process.env.AGENT_RUN_ID || `agent-${Date.now()}`);
  const runDir = path.join(process.cwd(), "artifacts", "agent-runs", runId);
  await ensureDir(runDir).catch(() => {});
  await writeJson(path.join(runDir, "summary.json"), {
    runId,
    status: "failed",
    reason: error instanceof Error ? error.message : String(error)
  }).catch(() => {});

  console.error(`[agent] fatal error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  process.exit(1);
});
