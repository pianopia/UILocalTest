const fs = require("node:fs/promises");
const path = require("node:path");

function sanitizeSegment(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function captureStep(page, testInfo, stepName) {
  const targetDir = path.join(
    process.cwd(),
    "artifacts",
    "screenshots",
    sanitizeSegment(testInfo.project.name),
    sanitizeSegment(testInfo.title)
  );
  const fileName = `${Date.now()}-${sanitizeSegment(stepName)}.png`;
  const filePath = path.join(targetDir, fileName);

  await ensureDir(targetDir);
  await page.screenshot({ path: filePath, fullPage: true });
  await testInfo.attach(`screenshot:${stepName}`, {
    path: filePath,
    contentType: "image/png"
  });

  return filePath;
}

async function writeJsonArtifact(testInfo, name, data) {
  const targetDir = path.join(
    process.cwd(),
    "artifacts",
    "results",
    sanitizeSegment(testInfo.project.name),
    sanitizeSegment(testInfo.title)
  );
  const filePath = path.join(targetDir, `${sanitizeSegment(name)}.json`);

  await ensureDir(targetDir);
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await testInfo.attach(`result:${name}`, {
    path: filePath,
    contentType: "application/json"
  });

  return filePath;
}

module.exports = {
  captureStep,
  writeJsonArtifact
};
