import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const tempDir = mkdtempSync(join(tmpdir(), "cli-manager-session-title-"));
process.on("exit", () => rmSync(tempDir, { recursive: true, force: true }));

const source = readFileSync(new URL("../src/features/terminal/api/sessionAutoTitle.ts", import.meta.url), "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  fileName: "sessionAutoTitle.ts",
}).outputText;
writeFileSync(join(tempDir, "sessionAutoTitle.mjs"), output, "utf8");
const { buildPromptSessionTitle, uniquifySessionTitle, resolveProjectRenameTabTitle } =
  await import(pathToFileURL(join(tempDir, "sessionAutoTitle.mjs")).href);

test("prompt titles collapse whitespace and truncate long text", () => {
  assert.equal(buildPromptSessionTitle("  修复\n全屏 重绘\t问题  "), "修复 全屏 重绘 问题");
  assert.equal(buildPromptSessionTitle("   "), null);
  assert.equal(buildPromptSessionTitle(undefined), null);
  const long = buildPromptSessionTitle("x".repeat(100));
  assert.equal(long.length, 72);
  assert.ok(long.endsWith("..."));
});

test("duplicate default titles get a sequence number", () => {
  assert.equal(uniquifySessionTitle([], "bankbook"), "bankbook");
  assert.equal(uniquifySessionTitle(["bankbook"], "bankbook"), "bankbook 2");
  assert.equal(uniquifySessionTitle(["bankbook", "bankbook 2"], "bankbook"), "bankbook 3");
  assert.equal(uniquifySessionTitle(["bankbook", "bankbook 3"], "bankbook"), "bankbook 2");
  assert.equal(uniquifySessionTitle(["bankbook"], "other"), "other");
});

test("inherited numbered titles continue the same sequence instead of stacking suffixes", () => {
  assert.equal(uniquifySessionTitle(["bankbook", "bankbook 2"], "bankbook 2"), "bankbook 3");
  assert.equal(uniquifySessionTitle(["bankbook 2"], "bankbook 2"), "bankbook 3");
  // 项目名本身像序号（"Node 18"）且不存在 "Node 2" 前缀序列时，不拆前缀。
  assert.equal(uniquifySessionTitle(["Node 18"], "Node 18"), "Node 18 2");
});

test("project rename cascade only follows default titles and keeps sequence numbers", () => {
  const projects = [{ id: "p1", name: "bankbook" }, { id: "p2", name: "ledger" }];
  const base = { id: "s1", title: "bankbook", projectId: "p1" };
  assert.equal(resolveProjectRenameTabTitle(base, "bankbook2", projects), "bankbook2");
  assert.equal(
    resolveProjectRenameTabTitle({ ...base, title: "bankbook 3" }, "bankbook2", projects),
    "bankbook2 3"
  );
  // 手动重命名（custom）与 prompt 自动命名（prompt）不参与项目重命名级联。
  assert.equal(resolveProjectRenameTabTitle({ ...base, titleSource: "custom" }, "bankbook2", projects), null);
  assert.equal(resolveProjectRenameTabTitle({ ...base, titleSource: "prompt" }, "bankbook2", projects), null);
  // 默认标题不是项目名（例如自定义命名的 "Terminal"）时不强行改名。
  assert.equal(resolveProjectRenameTabTitle({ ...base, title: "Terminal" }, "bankbook2", projects), null);
  // 无法定位旧项目名时不改。
  assert.equal(resolveProjectRenameTabTitle({ ...base, projectId: "missing" }, "bankbook2", projects), null);
});
