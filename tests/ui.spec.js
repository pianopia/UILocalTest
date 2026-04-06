const { test, expect } = require("@playwright/test");
const { evaluateUiWithOllama } = require("../src/ollama/client");
const { captureStep, writeJsonArtifact } = require("./helpers/artifacts");

test("UI smoke test with Ollama validation", async ({ page }, testInfo) => {
  const userPrompt = String(process.env.TEST_PROMPT || "").trim();
  const targetInput = String(process.env.TEST_TARGET || process.env.TEST_PATH || "/").trim() || "/";

  await test.step("Navigate", async () => {
    await page.goto(targetInput, { waitUntil: "domcontentloaded" });
    await captureStep(page, testInfo, "01-navigate");
  });

  const observation = await test.step("Collect page state", async () => {
    const title = await page.title();
    const firstHeading = ((await page.locator("h1").first().textContent().catch(() => "")) || "").trim();
    const bodyPreview = (
      (await page.locator("body").innerText().catch(() => "")) || ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);

    const payload = {
      url: page.url(),
      title,
      firstHeading,
      bodyPreview
    };

    await captureStep(page, testInfo, "02-collected");
    await writeJsonArtifact(testInfo, "observation", payload);
    return payload;
  });

  expect(observation.title, "Page title must not be empty").not.toBe("");

  const result = await test.step("Evaluate by Ollama model", async () => {
    const aiResult = await evaluateUiWithOllama({
      model: process.env.OLLAMA_MODEL,
      ollamaBaseUrl: process.env.OLLAMA_BASE_URL,
      timeoutMs: Number(process.env.OLLAMA_TIMEOUT_MS || 45000),
      observation,
      userPrompt
    });

    await writeJsonArtifact(testInfo, "ollama-result", aiResult);
    await writeJsonArtifact(testInfo, "test-input", { prompt: userPrompt, target: targetInput });
    await captureStep(page, testInfo, "03-final");
    return aiResult;
  });

  expect(result.passed, `Ollama failed: ${result.reason}`).toBe(true);
});
