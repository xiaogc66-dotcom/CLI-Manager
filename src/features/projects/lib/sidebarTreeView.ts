import type { Project, TreeNode as TNode } from "../../../shared/types/index";

export interface SidebarTreeTaskEntry {
  workspan: { id: string };
  primarySessionId: string;
  title: string;
}

export interface VisibleTreeNode {
  key: string;
  kind: "all-terminals" | "group" | "project" | "worktree" | "task";
  parentGroupKey: string | null;
  groupId?: string;
  groupName?: string;
  projectId?: string;
  worktreeId?: string;
  /** 任务节点对应的主会话 ID，用于回车/空格激活。 */
  taskSessionId?: string;
  isOpen?: boolean;
  hasChildren?: boolean;
  firstChildKey?: string | null;
}

export const EMPTY_TREE_TASKS: ReadonlyMap<string, readonly SidebarTreeTaskEntry[]> = new Map();

export function worktreeListCollapseId(projectId: string): string {
  return `project-worktrees:${projectId}`;
}

export function treeNodeKey(node: TNode): string {
  if (node.type === "group") return `g:${node.group.id}`;
  if (node.type === "worktree") return `wt:${node.worktree.id}`;
  return `p:${node.project.id}`;
}

export function taskNodeKey(workspanId: string): string {
  return `t:${workspanId}`;
}

// 项目搜索匹配名称、路径、远端路径与 CLI 工具字段。
export function matchesProjectQuery(project: Project, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const keywords = [project.name, project.path, project.remote_path, project.cli_tool]
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return keywords.some((value) => value.includes(normalizedQuery));
}

export function matchesGroupQuery(groupName: string, normalizedQuery: string): boolean {
  return normalizedQuery.length > 0 && groupName.trim().toLowerCase().includes(normalizedQuery);
}

/**
 * 按搜索词过滤项目树，同时产出每个项目可见的任务列表：
 * 分组或项目命中时保留其全部任务；仅任务标题命中时只保留命中的任务。
 */
export function filterTreeWithTasks<T extends SidebarTreeTaskEntry>(
  nodes: TNode[],
  query: string,
  tasksByProject: ReadonlyMap<string, readonly T[]>,
): { tree: TNode[]; tasksByProject: Map<string, T[]> } {
  const normalizedQuery = query.trim().toLowerCase();
  const filteredTasks = new Map<string, T[]>();
  if (!normalizedQuery) {
    for (const [projectId, items] of tasksByProject) filteredTasks.set(projectId, [...items]);
    return { tree: nodes, tasksByProject: filteredTasks };
  }

  const keepAllTasks = (node: TNode) => {
    if (node.type === "group") {
      node.children.forEach(keepAllTasks);
      return;
    }
    const items = tasksByProject.get(node.project.id);
    if (items?.length) filteredTasks.set(node.project.id, [...items]);
  };

  const walk = (list: TNode[]): TNode[] => {
    const result: TNode[] = [];
    for (const node of list) {
      if (node.type === "project") {
        if (matchesProjectQuery(node.project, normalizedQuery)) {
          keepAllTasks(node);
          result.push(node);
          continue;
        }
        const worktrees = (node.worktrees ?? []).filter((worktree) =>
          worktree.name.toLowerCase().includes(normalizedQuery)
          || worktree.branch.toLowerCase().includes(normalizedQuery)
        );
        const tasks = (tasksByProject.get(node.project.id) ?? []).filter((item) =>
          item.title.toLowerCase().includes(normalizedQuery)
        );
        if (tasks.length > 0) filteredTasks.set(node.project.id, tasks);
        if (worktrees.length > 0 || tasks.length > 0) {
          result.push({ ...node, worktrees });
        }
        continue;
      }

      if (node.type === "worktree") {
        const matchesWorktree = node.worktree.name.toLowerCase().includes(normalizedQuery)
          || node.worktree.branch.toLowerCase().includes(normalizedQuery);
        if (matchesWorktree) {
          keepAllTasks(node);
          result.push(node);
        }
        continue;
      }

      if (matchesGroupQuery(node.group.name, normalizedQuery)) {
        keepAllTasks(node);
        result.push(node);
        continue;
      }

      const children = walk(node.children);
      if (children.length > 0) result.push({ ...node, children });
    }
    return result;
  };

  return { tree: walk(nodes), tasksByProject: filteredTasks };
}

// 把树按折叠状态与项目任务摊平为可见行序列，供键盘导航与焦点管理使用。
export function flattenVisibleTree(
  nodes: TNode[],
  collapsedIds: Set<string>,
  tasksByProject: ReadonlyMap<string, readonly SidebarTreeTaskEntry[]> = EMPTY_TREE_TASKS,
  parentGroupKey: string | null = null,
  out: VisibleTreeNode[] = []
): VisibleTreeNode[] {
  for (const node of nodes) {
    if (node.type === "group") {
      const currentKey = `g:${node.group.id}`;
      const isOpen = !collapsedIds.has(node.group.id);
      const firstChildKey = node.children.length > 0 ? treeNodeKey(node.children[0]) : null;
      out.push({
        key: currentKey,
        kind: "group",
        parentGroupKey,
        groupId: node.group.id,
        groupName: node.group.name,
        isOpen,
        hasChildren: node.children.length > 0,
        firstChildKey,
      });
      if (isOpen) {
        flattenVisibleTree(node.children, collapsedIds, tasksByProject, currentKey, out);
      }
      continue;
    }

    if (node.type === "worktree") {
      out.push({
        key: `wt:${node.worktree.id}`,
        kind: "worktree",
        parentGroupKey,
        projectId: node.project.id,
        worktreeId: node.worktree.id,
      });
      continue;
    }

    const projectWorktrees = node.worktrees ?? [];
    const projectTasks = tasksByProject.get(node.project.id) ?? [];
    const isOpen = !collapsedIds.has(worktreeListCollapseId(node.project.id));
    const firstWorktreeKey = projectWorktrees.length > 0 ? `wt:${projectWorktrees[0].id}` : null;
    const firstTaskKey = projectTasks.length > 0 ? taskNodeKey(projectTasks[0].workspan.id) : null;
    out.push({
      key: `p:${node.project.id}`,
      kind: "project",
      parentGroupKey,
      projectId: node.project.id,
      isOpen,
      hasChildren: projectWorktrees.length > 0 || projectTasks.length > 0,
      firstChildKey: firstWorktreeKey ?? firstTaskKey,
    });
    if (!isOpen) continue;
    for (const worktree of projectWorktrees) {
      out.push({
        key: `wt:${worktree.id}`,
        kind: "worktree",
        parentGroupKey: `p:${node.project.id}`,
        projectId: node.project.id,
        worktreeId: worktree.id,
      });
    }
    for (const item of projectTasks) {
      out.push({
        key: taskNodeKey(item.workspan.id),
        kind: "task",
        parentGroupKey: `p:${node.project.id}`,
        projectId: node.project.id,
        taskSessionId: item.primarySessionId,
      });
    }
  }
  return out;
}
