import type { Project, TerminalSession, TreeNode } from "../../../shared/types/index";
import type { TerminalWorkspan } from "../api/terminalWorkspan";
import { collectWorkspanSessionIds } from "../api/terminalWorkspan";

export interface SidebarTaskGroupPathEntry {
  id: string;
  name: string;
}

export interface SidebarTaskGroupItem {
  workspan: TerminalWorkspan;
  sessionIds: string[];
  primarySessionId: string;
  singleSession: TerminalSession | null;
  title: string;
}

export interface SidebarTaskProjectGroup {
  project: Project;
  /** 由外到内的祖先分组路径，用于在侧边栏还原项目层级。 */
  groupPath: SidebarTaskGroupPathEntry[];
  items: SidebarTaskGroupItem[];
}

export interface SidebarTaskGroups {
  groups: SidebarTaskProjectGroup[];
  unbound: SidebarTaskGroupItem[];
}

export interface BuildSidebarTaskGroupsInput {
  workspans: readonly TerminalWorkspan[];
  sessions: readonly TerminalSession[];
  projects: readonly Project[];
  tree: readonly TreeNode[];
  workspanTitle: (workspan: TerminalWorkspan, singleSession: TerminalSession | null, sessionCount: number) => string;
}

interface ProjectOrderEntry {
  project: Project;
  groupPath: SidebarTaskGroupPathEntry[];
}

function collectProjectOrder(
  tree: readonly TreeNode[],
  projects: readonly Project[],
): Map<string, ProjectOrderEntry> {
  const order = new Map<string, ProjectOrderEntry>();
  const walk = (nodes: readonly TreeNode[], groupPath: SidebarTaskGroupPathEntry[]) => {
    for (const node of nodes) {
      if (node.type === "group") {
        walk(node.children, [...groupPath, { id: node.group.id, name: node.group.name }]);
      } else if (node.type === "project" && !order.has(node.project.id)) {
        order.set(node.project.id, { project: node.project, groupPath });
      }
    }
  };
  walk(tree, []);
  for (const project of projects) {
    if (!order.has(project.id)) order.set(project.id, { project, groupPath: [] });
  }
  return order;
}

/**
 * 把 Workspan 任务按所属项目分组，组内保持 workspans 原顺序；
 * 项目按项目树（分组递归 → 项目）顺序输出，找不到所属项目的任务归入 unbound。
 */
export function buildSidebarTaskGroups({
  workspans,
  sessions,
  projects,
  tree,
  workspanTitle,
}: BuildSidebarTaskGroupsInput): SidebarTaskGroups {
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const order = collectProjectOrder(tree, projects);
  const itemsByProject = new Map<string, SidebarTaskGroupItem[]>();
  const unbound: SidebarTaskGroupItem[] = [];

  for (const workspan of workspans) {
    const memberSessions = collectWorkspanSessionIds(workspan)
      .map((sessionId) => sessionById.get(sessionId))
      .filter((session): session is TerminalSession => Boolean(session));
    if (memberSessions.length === 0) continue;
    const singleSession = memberSessions.length === 1 ? memberSessions[0] : null;
    const activeSession = workspan.activeSessionId ? sessionById.get(workspan.activeSessionId) ?? null : null;
    const primarySession = activeSession ?? memberSessions[0];
    const projectId = primarySession.projectId
      ?? memberSessions.find((session) => Boolean(session.projectId))?.projectId
      ?? null;
    const item: SidebarTaskGroupItem = {
      workspan,
      sessionIds: memberSessions.map((session) => session.id),
      primarySessionId: primarySession.id,
      singleSession,
      title: workspanTitle(workspan, singleSession, memberSessions.length),
    };
    if (projectId && order.has(projectId)) {
      const list = itemsByProject.get(projectId) ?? [];
      list.push(item);
      itemsByProject.set(projectId, list);
    } else {
      unbound.push(item);
    }
  }

  const groups: SidebarTaskProjectGroup[] = [];
  for (const [projectId, entry] of order) {
    const items = itemsByProject.get(projectId);
    if (items?.length) groups.push({ project: entry.project, groupPath: entry.groupPath, items });
  }
  return { groups, unbound };
}
