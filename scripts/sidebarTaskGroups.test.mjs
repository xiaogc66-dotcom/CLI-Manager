import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const tempDir = mkdtempSync(join(tmpdir(), "cli-manager-sidebar-tasks-"));
process.on("exit", () => rmSync(tempDir, { recursive: true, force: true }));

function transpile(sourcePath, outputName, transform = (code) => code) {
  const source = readFileSync(new URL(sourcePath, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
    fileName: sourcePath,
  }).outputText;
  writeFileSync(join(tempDir, outputName), transform(output), "utf8");
}

transpile("../src/features/terminal/api/terminalPaneTree.ts", "terminalPaneTree.mjs");
transpile(
  "../src/features/terminal/api/terminalWorkspan.ts",
  "terminalWorkspan.mjs",
  (code) => code.replace('from "./terminalPaneTree"', 'from "./terminalPaneTree.mjs"')
);
transpile(
  "../src/features/terminal/lib/sidebarTaskGroups.ts",
  "sidebarTaskGroups.mjs",
  (code) => code.replace('from "../api/terminalWorkspan"', 'from "./terminalWorkspan.mjs"')
);

const { createTerminalWorkspan } = await import(pathToFileURL(join(tempDir, "terminalWorkspan.mjs")).href);
const { buildSidebarTaskGroups } = await import(pathToFileURL(join(tempDir, "sidebarTaskGroups.mjs")).href);

function makeProject(id, name) {
  return { id, name, cli_tool: "claude" };
}

const tree = [
  {
    type: "group",
    group: { id: "g1", name: "客户端" },
    children: [
      { type: "group", group: { id: "g2", name: "海外" }, children: [{ type: "project", project: makeProject("p2", "beta") }] },
      { type: "project", project: makeProject("p1", "bankbook") },
    ],
  },
  { type: "project", project: makeProject("p3", "root-proj") },
];
const projects = [makeProject("p3", "root-proj"), makeProject("p2", "beta"), makeProject("p1", "bankbook")];

const sessions = [
  { id: "s1", projectId: "p1", title: "bankbook" },
  { id: "s2", projectId: "p1", title: "修复登录" },
  { id: "s3", projectId: "p2", title: "beta" },
  { id: "s4", projectId: "p3", title: "root-proj" },
  { id: "s5", title: "Terminal" },
];
const workspans = [
  createTerminalWorkspan("w1", "pane1", "s1"),
  createTerminalWorkspan("w3", "pane3", "s3"),
  createTerminalWorkspan("w2", "pane2", "s2"),
  createTerminalWorkspan("w4", "pane4", "s4"),
  createTerminalWorkspan("w5", "pane5", "s5"),
];
const workspanTitle = (workspan, singleSession, count) => (
  workspan.customTitle ?? singleSession?.title ?? `Workspan · ${count}`
);

test("tasks are grouped by project hierarchy in tree order", () => {
  const result = buildSidebarTaskGroups({ workspans, sessions, projects, tree, workspanTitle });
  assert.deepEqual(result.groups.map((group) => group.project.id), ["p2", "p1", "p3"]);
  assert.deepEqual(result.groups[0].groupPath.map((entry) => entry.name), ["客户端", "海外"]);
  assert.deepEqual(result.groups[1].groupPath.map((entry) => entry.name), ["客户端"]);
  assert.deepEqual(result.groups[2].groupPath, []);
  const p1 = result.groups.find((group) => group.project.id === "p1");
  // 同一项目内保持 workspans 原顺序
  assert.deepEqual(p1.items.map((item) => item.workspan.id), ["w1", "w2"]);
  assert.deepEqual(p1.items.map((item) => item.title), ["bankbook", "修复登录"]);
  assert.deepEqual(result.unbound.map((item) => item.workspan.id), ["w5"]);
});

test("multi-session workspans fall back to the workspan title and use the active session as primary", () => {
  const multiWorkspan = {
    id: "w6",
    customTitle: null,
    paneTree: {
      type: "leaf",
      id: "pane6",
      sessionIds: ["s4", "s3"],
      activeSessionId: "s3",
    },
    activePaneId: "pane6",
    activeSessionId: "s3",
  };
  const result = buildSidebarTaskGroups({
    workspans: [multiWorkspan],
    sessions,
    projects,
    tree,
    workspanTitle,
  });
  const item = result.groups.find((group) => group.project.id === "p2").items[0];
  assert.equal(item.title, "Workspan · 2");
  assert.equal(item.singleSession, null);
  assert.equal(item.primarySessionId, "s3");
  assert.deepEqual(item.sessionIds, ["s4", "s3"]);
});

test("workspans whose sessions are all gone are skipped", () => {
  const result = buildSidebarTaskGroups({
    workspans: [createTerminalWorkspan("w7", "pane7", "missing-session")],
    sessions,
    projects,
    tree,
    workspanTitle,
  });
  assert.equal(result.groups.length, 0);
  assert.equal(result.unbound.length, 0);
});
