import { createContext, useContext, type MouseEvent as ReactMouseEvent } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import type { Project, TerminalScope, WorktreeRecord } from "../../../shared/types/index";
import type { ProviderBadge } from "../api/projectStore";
import type { SessionStatus } from "../../terminal/state";

export interface TreeActions {
  selectedId: string | null;
  selectedProjectIds: Set<string>;
  selectedGroupIds: Set<string>;
  selectedWorktreeIds: Set<string>;
  projectScopedTerminalViewEnabled: boolean;
  terminalScope: TerminalScope;
  newGroupParentId: string | null;
  collapsedIds: Set<string>;
  renamingGroupId: string | null;
  renamingProjectId: string | null;
  providerBadges: Record<string, ProviderBadge>;
  pinnedProjects: Project[];
  pinnedSectionCollapsed: boolean;
  isProjectPinned: (projectId: string) => boolean;
  onToggleProjectPinned: (projectId: string) => void;
  onTogglePinnedSection: () => void;
  onSelectProject: (e: ReactMouseEvent, p: Project) => void;
  onSelectProjectByKeyboard: (p: Project) => void;
  onSelectGroup: (e: ReactMouseEvent, groupId: string, forceExpanded: boolean) => void;
  onSelectGroupScope: (groupId: string) => void;
  onOpenProject: (p: Project) => void;
  onStartGroup: (groupId: string) => void;
  onRequestDeleteProject: (p: Project) => void;
  onRequestDeleteGroup: (groupId: string, groupName: string) => void;
  onRenameConfirm: (id: string, newName: string) => void;
  onCancelRename: () => void;
  onProjectRenameConfirm: (id: string, newName: string) => void;
  onCancelProjectRename: () => void;
  onContextMenuProject: (e: ReactMouseEvent, p: Project, fromPinned?: boolean) => void;
  /** 「定位位置」：把已置顶项目的副本定位回主列表中的真实位置。 */
  onLocateProject: (p: Project) => void;
  /** 最近一次定位请求；nonce 变化即触发重新滚动（同项目重复定位靠它生效）。 */
  locateRequest: { projectId: string; projectName: string; nonce: number } | null;
  onSelectWorktree: (e: ReactMouseEvent, worktree: WorktreeRecord) => void;
  onOpenWorktree: (project: Project, worktree: WorktreeRecord) => void;
  onContextMenuWorktree: (e: ReactMouseEvent, project: Project, worktree: WorktreeRecord) => void;
  onContextMenuGroup: (e: ReactMouseEvent, groupId: string, groupName: string) => void;
  onCreateGroup: (parentId: string | null, name: string, appearance?: { icon: string; color: string }) => void;
  /** 更新既有节点的外观标记；未传的字段保持不变。 */
  onUpdateAppearance: (target: { kind: "group" | "project"; id: string }, next: { icon?: string; color?: string }) => void;
  onCancelNewGroup: () => void;
  toggleCollapsed: (id: string) => void;
  getProjectStatus: (projectId: string) => SessionStatus | null;
  getProjectTerminalCount: (projectId: string) => number;
  isPathInvalid: (projectId: string) => boolean;
  onDragEnd: (event: DragEndEvent) => void;
}

export const TreeContext = createContext<TreeActions | null>(null);

export { worktreeListCollapseId } from "../lib/sidebarTreeView";

export function useTreeActions(): TreeActions {
  const ctx = useContext(TreeContext);
  if (!ctx) throw new Error("useTreeActions must be used within TreeContext.Provider");
  return ctx;
}
