const { spawn } = require("node:child_process");
const { loadRuntimeSettings, resolveEnvironment } = require("./config/store");

function parseArgs(argv) {
  let requestedEnv = process.env.TEST_ENV || "";
  let requestedPrompt = process.env.TEST_PROMPT || "";
  let requestedTarget = process.env.TEST_TARGET || process.env.TEST_PATH || "/";
  const passthroughArgs = [];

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

    if (token === "--prompt" && argv[i + 1]) {
      requestedPrompt = argv[i + 1];
      i += 1;
      continue;
    }

    if (token.startsWith("--prompt=")) {
      requestedPrompt = token.slice("--prompt=".length);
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

    if (token === "--path" && argv[i + 1]) {
      requestedTarget = argv[i + 1];
      i += 1;
      continue;
    }

    if (token.startsWith("--path=")) {
      requestedTarget = token.slice("--path=".length);
      continue;
    }

    passthroughArgs.push(token);
  }

  return { requestedEnv, requestedPrompt, requestedTarget, passthroughArgs };
}

function runPlaywright() {
  const { requestedEnv, requestedPrompt, requestedTarget, passthroughArgs } = parseArgs(process.argv.slice(2));
  const settings = loadRuntimeSettings();
  const { envName, envConfig } = resolveEnvironment(settings, requestedEnv || settings.defaultEnvironment);
  const npxCommand = process.platform === "win32" ? "npx.cmd" : "npx";
  const childEnv = {
    ...process.env,
    TEST_ENV: envName,
    BASE_URL: envConfig.baseURL,
    OLLAMA_MODEL: envConfig.ollamaModel,
    OLLAMA_BASE_URL: settings.ollama.baseUrl,
    OLLAMA_TIMEOUT_MS: String(settings.ollama.timeoutMs),
    TEST_PROMPT: requestedPrompt,
    TEST_TARGET: requestedTarget || "/",
    TEST_PATH: requestedTarget || "/"
  };

  // Keep output explicit so Linux/macOS users can immediately find artifacts.
  console.log(`[run-tests] environment=${envName}`);
  console.log(`[run-tests] baseURL=${envConfig.baseURL}`);
  console.log(`[run-tests] ollamaModel=${envConfig.ollamaModel}`);
  console.log(`[run-tests] target=${requestedTarget || "/"}`);
  if (requestedPrompt) {
    console.log(`[run-tests] prompt=${requestedPrompt}`);
  }

  const child = spawn(npxCommand, ["playwright", "test", ...passthroughArgs], {
    stdio: "inherit",
    env: childEnv
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }

    process.exit(code ?? 1);
  });
}

runPlaywright();
