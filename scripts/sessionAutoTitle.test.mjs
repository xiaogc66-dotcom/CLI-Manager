import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const compiled = await build({
  entryPoints: ["src/features/terminal/api/sessionAutoTitle.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const {
  buildPromptSessionTitle,
  buildSmartTitleInput,
  normalizeGeneratedSessionTitle,
  truncateTitleText,
  uniquifySessionTitle,
  resolveProjectRenameTabTitle,
} = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`
);

test("prompt titles collapse whitespace and truncate long text", () => {
  assert.equal(buildPromptSessionTitle("  修复\n全屏 重绘\t问题  "), "修复 全屏 重绘 问题");
  assert.equal(buildPromptSessionTitle("   "), null);
  assert.equal(buildPromptSessionTitle(undefined), null);
  const long = buildPromptSessionTitle("x".repeat(100));
  assert.equal(Array.from(long).length, 24);
  assert.ok(long.endsWith("..."));
  assert.equal(truncateTitleText("a".repeat(10), 8), "aaaaa...");
});

test("prompt titles strip fillers, paths, greetings and keep the first sentence", () => {
  assert.equal(
    buildPromptSessionTitle("请帮我看看，为什么标签名称会自动截断？另外还有问题"),
    "为什么标签名称会自动截断",
  );
  assert.equal(buildPromptSessionTitle("对外接口文档：E:\\bankbook\\docs\\api.md"), "对外接口文档");
  assert.equal(buildPromptSessionTitle("E:\\mallbook\\src"), null);
  assert.equal(buildPromptSessionTitle("Please help me fix the login bug"), "fix the login bug");
  assert.equal(buildPromptSessionTitle("你好！帮我修复登录问题。另外再看下日志"), "修复登录问题");
  assert.equal(buildPromptSessionTitle("[Image #1] 看看这个报错"), "看看这个报错");
  const long = buildPromptSessionTitle("请帮我实现一个非常复杂的分账回执定时任务调度与重试补偿功能");
  assert.equal(Array.from(long).length, 24);
  assert.ok(long.endsWith("..."));
});

test("smart title input keeps cleaned prompt text and bounded length", () => {
  assert.equal(
    buildSmartTitleInput("<system-reminder>ignore</system-reminder>\n真实请求 内容"),
    "真实请求 内容",
  );
  assert.equal(buildSmartTitleInput("   "), null);
  assert.equal(Array.from(buildSmartTitleInput("a".repeat(1500))).length, 1000);
  assert.equal(normalizeGeneratedSessionTitle("  \"修复登录问题。\"  "), "修复登录问题");
  assert.equal(normalizeGeneratedSessionTitle("   "), null);
  const long = normalizeGeneratedSessionTitle("长".repeat(60));
  assert.equal(Array.from(long).length, 32);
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
  // 手动重命名（custom）、prompt 自动命名与智能命名（smart）不参与项目重命名级联。
  assert.equal(resolveProjectRenameTabTitle({ ...base, titleSource: "custom" }, "bankbook2", projects), null);
  assert.equal(resolveProjectRenameTabTitle({ ...base, titleSource: "prompt" }, "bankbook2", projects), null);
  assert.equal(resolveProjectRenameTabTitle({ ...base, titleSource: "smart" }, "bankbook2", projects), null);
  // 默认标题不是项目名（例如自定义命名的 "Terminal"）时不强行改名。
  assert.equal(resolveProjectRenameTabTitle({ ...base, title: "Terminal" }, "bankbook2", projects), null);
  // 无法定位旧项目名时不改。
  assert.equal(resolveProjectRenameTabTitle({ ...base, projectId: "missing" }, "bankbook2", projects), null);
});

test("smart tab title reuses smart-title settings and updates prompt titles only", () => {
  const smartSource = readFileSync(new URL("../src/features/terminal/api/terminalSmartTitle.ts", import.meta.url), "utf8");
  const runtimeSource = readFileSync(new URL("../src/features/terminal/store/terminalRuntime.ts", import.meta.url), "utf8");
  const libSource = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
  const titleRust = readFileSync(new URL("../src-tauri/src/features/history/title.rs", import.meta.url), "utf8");
  assert.match(smartSource, /historySmartTitle/);
  assert.match(smartSource, /invoke<unknown>\("terminal_title_generate", \{ request: \{ text: trimmed \} \}\)/);
  assert.match(smartSource, /normalizeGeneratedSessionTitle\(raw\)/);
  assert.match(runtimeSource, /function scheduleSmartSessionTitle\(/);
  assert.match(runtimeSource, /target\.titleSource !== "prompt"/);
  assert.match(runtimeSource, /titleSource: "smart" as const/);
  assert.match(libSource, /commands::history_title::terminal_title_generate/);
  assert.match(titleRust, /pub\(crate\) async fn terminal_title_generate/);
  assert.match(titleRust, /effective_prompt\(Some\(&selection\)\)/);
});
