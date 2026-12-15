import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const layoutSource = readFileSync(new URL("../src/shared/lib/workspaceLayout.ts", import.meta.url), "utf8");
const settingsStoreSource = readFileSync(new URL("../src/shared/preferences/settingsStore.ts", import.meta.url), "utf8");

test("workspace layout v4 persists both sidebar docks, auxiliary visibility and sidebar task position", () => {
  assert.match(layoutSource, /version: 4/);
  assert.match(layoutSource, /projectSidebarSide: WorkspaceDockSide/);
  assert.match(layoutSource, /projectSidebarSide: "left"/);
  assert.match(layoutSource, /terminalSidePanelVisible: boolean/);
  assert.match(layoutSource, /workspanTabBarVisible: boolean/);
  assert.match(layoutSource, /terminalSidePanelVisible: true/);
  assert.match(layoutSource, /workspanTabBarVisible: true/);
  assert.match(layoutSource, /WorkspanTabBarPosition = WorkspanTabBarDockPosition \| "sidebar"/);
  assert.match(layoutSource, /workspanTabBarPosition: "sidebar"/);
  assert.match(layoutSource, /updateWorkspaceLayout/);
});

test("workspace layout migration validates every field and persists upgraded values", () => {
  assert.match(layoutSource, /raw\.projectSidebarSide === "left" \|\| raw\.projectSidebarSide === "right"/);
  assert.match(layoutSource, /typeof raw\.terminalSidePanelVisible === "boolean"/);
  assert.match(layoutSource, /typeof raw\.workspanTabBarVisible === "boolean"/);
  assert.match(layoutSource, /raw\.workspanTabBarPosition === "sidebar" \|\| raw\.workspanTabBarPosition === "bottom" \|\| raw\.workspanTabBarPosition === "top"/);
  assert.match(settingsStoreSource, /const storedWorkspaceLayout = entries\.workspaceLayout/);
  assert.match(settingsStoreSource, /JSON\.stringify\(storedWorkspaceLayout\) !== JSON\.stringify\(workspaceLayout\)/);
  assert.match(settingsStoreSource, /persistSetting\("workspaceLayout", workspaceLayout\)/);
});

async function loadWorkspaceLayoutModule() {
  const tempDir = mkdtempSync(join(tmpdir(), "cli-manager-workspace-layout-"));
  process.on("exit", () => rmSync(tempDir, { recursive: true, force: true }));
  const output = ts.transpileModule(layoutSource, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
    fileName: "workspaceLayout.ts",
  }).outputText;
  writeFileSync(join(tempDir, "workspaceLayout.mjs"), output, "utf8");
  return import(pathToFileURL(join(tempDir, "workspaceLayout.mjs")).href);
}

test("legacy v3 top tab bar migrates once to the sidebar task list", async () => {
  const { migrateWorkspaceLayout, WORKSPACE_LAYOUT_DEFAULTS } = await loadWorkspaceLayoutModule();
  assert.equal(WORKSPACE_LAYOUT_DEFAULTS.workspanTabBarPosition, "sidebar");
  assert.equal(migrateWorkspaceLayout({ version: 3, workspanTabBarPosition: "top" }).workspanTabBarPosition, "sidebar");
  assert.equal(migrateWorkspaceLayout({ version: 4, workspanTabBarPosition: "top" }).workspanTabBarPosition, "top");
  assert.equal(migrateWorkspaceLayout({ version: 4, workspanTabBarPosition: "bottom" }).workspanTabBarPosition, "bottom");
  assert.equal(migrateWorkspaceLayout({ version: 4, workspanTabBarPosition: "sidebar" }).workspanTabBarPosition, "sidebar");
  assert.equal(migrateWorkspaceLayout({ workspanTabBarPosition: "bottom" }).workspanTabBarPosition, "bottom");
  assert.equal(migrateWorkspaceLayout({ version: 3, workspanTabBarPosition: "unknown" }).workspanTabBarPosition, "sidebar");
  assert.equal(migrateWorkspaceLayout(null).workspanTabBarPosition, "sidebar");
  assert.equal(migrateWorkspaceLayout({ version: 3, workspanTabBarPosition: "top" }).version, 4);
});
