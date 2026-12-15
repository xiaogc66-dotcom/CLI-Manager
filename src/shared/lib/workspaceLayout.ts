export type WorkspaceDockSide = "left" | "right";
export type WorkspanTabBarDockPosition = "top" | "bottom";
export type WorkspanTabBarPosition = WorkspanTabBarDockPosition | "sidebar";

export interface WorkspaceLayoutSettings {
  version: 4;
  projectSidebarSide: WorkspaceDockSide;
  terminalSidePanelSide: WorkspaceDockSide;
  terminalSidePanelVisible: boolean;
  workspanTabBarPosition: WorkspanTabBarPosition;
  workspanTabBarVisible: boolean;
}

export const WORKSPACE_LAYOUT_DEFAULTS: WorkspaceLayoutSettings = {
  version: 4,
  projectSidebarSide: "left",
  terminalSidePanelSide: "right",
  terminalSidePanelVisible: true,
  workspanTabBarPosition: "sidebar",
  workspanTabBarVisible: true,
};

export type WorkspaceLayoutPatch = Partial<
  Pick<WorkspaceLayoutSettings, "projectSidebarSide" | "terminalSidePanelSide" | "terminalSidePanelVisible" | "workspanTabBarPosition" | "workspanTabBarVisible">
>;

export function updateWorkspaceLayout(
  current: WorkspaceLayoutSettings,
  patch: WorkspaceLayoutPatch,
): WorkspaceLayoutSettings {
  return {
    ...current,
    ...patch,
    version: WORKSPACE_LAYOUT_DEFAULTS.version,
  };
}

export function migrateWorkspaceLayout(value: unknown): WorkspaceLayoutSettings {
  const raw = typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
  const rawVersion = typeof raw.version === "number" ? raw.version : 0;
  let workspanTabBarPosition: WorkspanTabBarPosition;
  if (raw.workspanTabBarPosition === "sidebar" || raw.workspanTabBarPosition === "bottom" || raw.workspanTabBarPosition === "top") {
    // v3 及更早版本里 "top" 是旧默认值：升级后默认展示在左侧边栏，旧值一次性迁移到 sidebar。
    workspanTabBarPosition = raw.workspanTabBarPosition === "top" && rawVersion < 4
      ? "sidebar"
      : raw.workspanTabBarPosition;
  } else {
    workspanTabBarPosition = WORKSPACE_LAYOUT_DEFAULTS.workspanTabBarPosition;
  }

  return {
    version: WORKSPACE_LAYOUT_DEFAULTS.version,
    projectSidebarSide: raw.projectSidebarSide === "left" || raw.projectSidebarSide === "right"
      ? raw.projectSidebarSide
      : WORKSPACE_LAYOUT_DEFAULTS.projectSidebarSide,
    terminalSidePanelSide: raw.terminalSidePanelSide === "left" || raw.terminalSidePanelSide === "right"
      ? raw.terminalSidePanelSide
      : WORKSPACE_LAYOUT_DEFAULTS.terminalSidePanelSide,
    terminalSidePanelVisible: typeof raw.terminalSidePanelVisible === "boolean"
      ? raw.terminalSidePanelVisible
      : WORKSPACE_LAYOUT_DEFAULTS.terminalSidePanelVisible,
    workspanTabBarPosition,
    workspanTabBarVisible: typeof raw.workspanTabBarVisible === "boolean"
      ? raw.workspanTabBarVisible
      : WORKSPACE_LAYOUT_DEFAULTS.workspanTabBarVisible,
  };
}
