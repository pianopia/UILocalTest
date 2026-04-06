const DEFAULT_TIMEOUT_MS = 45000;

function safeJsonParse(rawText) {
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

function extractJsonObject(rawText) {
  const parsed = safeJsonParse(rawText);
  if (parsed) {
    return parsed;
  }

  const match = rawText.match(/\{[\s\S]*\}/);
  if (!match) {
    return null;
  }

  return safeJsonParse(match[0]);
}

function buildPrompt(observation, userPrompt) {
  const trimmedPrompt = String(userPrompt || "").trim();

  return [
    "You are a strict UI smoke test judge.",
    "Judge this page using these rules:",
    "1) title must not be empty",
    "2) firstHeading should not be empty",
    "3) bodyPreview must not contain obvious fatal keywords (500 error, exception, stack trace, not found).",
    "4) Follow userPrompt as additional constraints if it is not empty.",
    "Return only strict JSON with this shape:",
    '{"passed":true|false,"reason":"short reason","checks":{"titleOk":true|false,"headingOk":true|false,"errorKeywordOk":true|false}}',
    "",
    `userPrompt=${JSON.stringify(trimmedPrompt)}`,
    `observation=${JSON.stringify(observation)}`
  ].join("\n");
}

async function evaluateUiWithOllama({ model, ollamaBaseUrl, timeoutMs = DEFAULT_TIMEOUT_MS, observation, userPrompt }) {
  if (!model) {
    throw new Error("OLLAMA_MODEL is empty.");
  }

  if (!ollamaBaseUrl) {
    throw new Error("OLLAMA_BASE_URL is empty.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const endpoint = `${ollamaBaseUrl.replace(/\/+$/, "")}/api/chat`;

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0 },
        messages: [
          {
            role: "system",
            content: "You always output JSON and nothing else."
          },
          {
            role: "user",
            content: buildPrompt(observation, userPrompt)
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

  if (!parsed || typeof parsed.passed !== "boolean") {
    throw new Error(`Invalid Ollama response format: ${rawContent}`);
  }

  return {
    passed: parsed.passed,
    reason: typeof parsed.reason === "string" ? parsed.reason : "",
    checks: parsed.checks && typeof parsed.checks === "object" ? parsed.checks : {},
    model,
    raw: rawContent
  };
}

module.exports = {
  evaluateUiWithOllama
};
