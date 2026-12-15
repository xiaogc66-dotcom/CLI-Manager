import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const tempDir = mkdtempSync(join(tmpdir(), "cli-manager-sidebar-tree-tasks-"));
process.on("exit", () => rmSync(tempDir, { recursive: true, force: true }));

const source = readFileSync(
  new URL("../src/features/projects/lib/sidebarTreeView.ts", import.meta.url),
  "utf8",
);
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText;
const modulePath = join(tempDir, "sidebarTreeView.mjs");
writeFileSync(modulePath, output, "utf8");
const treeView = await import(pathToFileURL(modulePath).href);

const makeProject = (id, name) => ({ id, name, cli_tool: "claude", path: `C:/${name}`, remote_path: "" });
const makeWorktree = (id, name, branch) => ({ id, name, branch, path: `C:/wt-${id}`, status: "active" });
const task = (workspanId, primarySessionId, title) => ({
  workspan: { id: workspanId },
  primarySessionId,
  title,
});

const tree = [
  {
    type: "group",
    group: { id: "g1", name: "客户端" },
    children: [
      {
        type: "project",
        project: makeProject("p1", "bankbook"),
        worktrees: [makeWorktree("wt1", "feature-login", "feature/login")],
      },
      { type: "project", project: makeProject("p2", "mweb") },
    ],
  },
  { type: "project", project: makeProject("p3", "root-proj") },
];
const tasksByProject = new Map([
  ["p1", [task("w1", "s1", "修复登录")]],
  ["p2", [task("w2", "s2", "审核一下设计目录"), task("w3", "s3", "对外接口文档")]],
]);

test("flattenVisibleTree 把任务作为项目子行并遵守折叠状态", () => {
  const keys = (collapsedIds, tasks = tasksByProject) => treeView
    .flattenVisibleTree(tree, collapsedIds, tasks)
    .map((node) => node.key);
  assert.deepEqual(keys(new Set()), [
    "g:g1", "p:p1", "wt:wt1", "t:w1", "p:p2", "t:w2", "t:w3", "p:p3",
  ]);
  assert.deepEqual(keys(new Set(["g1"])), ["g:g1", "p:p3"]);
  assert.deepEqual(keys(new Set(["project-worktrees:p2"])), [
    "g:g1", "p:p1", "wt:wt1", "t:w1", "p:p2", "p:p3",
  ]);
  // 无任务时保持原有扁平结果（项目没有子项）。
  assert.deepEqual(keys(new Set(), new Map()), ["g:g1", "p:p1", "wt:wt1", "p:p2", "p:p3"]);
  const nodes = treeView.flattenVisibleTree(tree, new Set(), tasksByProject);
  const p1 = nodes.find((node) => node.key === "p:p1");
  const p2 = nodes.find((node) => node.key === "p:p2");
  const p3 = nodes.find((node) => node.key === "p:p3");
  assert.equal(p1.hasChildren, true);
  assert.equal(p1.isOpen, true);
  assert.equal(p1.firstChildKey, "wt:wt1");
  assert.equal(p2.hasChildren, true);
  assert.equal(p2.firstChildKey, "t:w2");
  assert.equal(p3.hasChildren, false);
  assert.equal(p3.firstChildKey, null);
  const taskNode = nodes.find((node) => node.key === "t:w2");
  assert.equal(taskNode.kind, "task");
  assert.equal(taskNode.parentGroupKey, "p:p2");
  assert.equal(taskNode.projectId, "p2");
  assert.equal(taskNode.taskSessionId, "s2");
});

test("filterTreeWithTasks 命中分组/项目时保留全部任务，仅任务标题命中时只保留命中任务", () => {
  const groupMatch = treeView.filterTreeWithTasks(tree, "客户端", tasksByProject);
  assert.equal(groupMatch.tree.length, 1);
  assert.equal(groupMatch.tree[0].children.length, 2);
  assert.deepEqual(groupMatch.tasksByProject.get("p1").map((item) => item.workspan.id), ["w1"]);
  assert.deepEqual(groupMatch.tasksByProject.get("p2").map((item) => item.workspan.id), ["w2", "w3"]);

  const projectMatch = treeView.filterTreeWithTasks(tree, "bankbook", tasksByProject);
  assert.deepEqual(projectMatch.tree.map((node) => node.group.id), ["g1"]);
  assert.deepEqual(projectMatch.tree[0].children.map((node) => node.project.id), ["p1"]);
  assert.deepEqual(projectMatch.tasksByProject.get("p1").map((item) => item.workspan.id), ["w1"]);
  assert.equal(projectMatch.tasksByProject.has("p2"), false);

  const taskMatch = treeView.filterTreeWithTasks(tree, "审核", tasksByProject);
  assert.deepEqual(taskMatch.tree.map((node) => node.group.id), ["g1"]);
  assert.deepEqual(taskMatch.tree[0].children.map((node) => node.project.id), ["p2"]);
  assert.deepEqual(taskMatch.tasksByProject.get("p2").map((item) => item.workspan.id), ["w2"]);
  assert.equal(taskMatch.tasksByProject.has("p1"), false);

  const worktreeMatch = treeView.filterTreeWithTasks(tree, "feature/login", tasksByProject);
  assert.deepEqual(worktreeMatch.tree[0].children.map((node) => node.project.id), ["p1"]);
  assert.deepEqual(worktreeMatch.tree[0].children[0].worktrees.map((wt) => wt.id), ["wt1"]);
  assert.equal(worktreeMatch.tasksByProject.has("p1"), false);

  const none = treeView.filterTreeWithTasks(tree, "not-found-anywhere", tasksByProject);
  assert.deepEqual(none.tree, []);
  assert.equal(none.tasksByProject.size, 0);

  const empty = treeView.filterTreeWithTasks(tree, "  ", tasksByProject);
  assert.equal(empty.tree, tree);
  assert.equal(empty.tasksByProject.get("p2").length, 2);
});

test("侧边栏接线：顶部独立任务区移除，任务子行与未归属列表接入项目树", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const sidebarView = read("../src/features/projects/components/SidebarView.tsx");
  const projectTree = read("../src/features/projects/components/ProjectTree.tsx");
  const treeNodeItem = read("../src/features/projects/components/TreeNodeItem.tsx");
  const taskList = read("../src/features/terminal/api/SidebarTaskList.tsx");

  assert.doesNotMatch(sidebarView, /SidebarTaskList/);
  assert.match(sidebarView, /<ProjectTree[\s\S]*?onActivateSession=\{onActivateSession\}/);
  assert.doesNotMatch(projectTree, /filterTreeNodes/);
  assert.match(projectTree, /useSidebarTasks/);
  assert.match(projectTree, /SidebarUnboundTaskList/);
  assert.match(projectTree, /filterTreeWithTasks/);
  assert.match(projectTree, /tasksByProject=\{visibleTasksByProject\}/);
  assert.match(projectTree, /current\.kind === "task"/);
  assert.match(treeNodeItem, /SidebarProjectTaskList/);
  assert.match(treeNodeItem, /tasksByProject=\{tasksByProject\}/);
  assert.match(treeNodeItem, /const hasChildren = projectWorktrees\.length > 0 \|\| projectTasks\.length > 0/);
  assert.match(taskList, /export function SidebarProjectTaskList/);
  assert.match(taskList, /export function SidebarUnboundTaskList/);
  assert.match(taskList, /export function useSidebarTasks/);
  assert.match(taskList, /const treeKey = `t:\$\{item\.workspan\.id\}`/);
  assert.doesNotMatch(taskList, /ui-sidebar-tasks"/);
  // 树内任务行由树的键盘处理器统一激活，行自身只处理未归属列表。
  assert.match(taskList, /onKeyDown=\{treeKey \? undefined :/);
});
