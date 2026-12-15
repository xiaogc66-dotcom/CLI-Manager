import { useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useShallow } from "zustand/shallow";
import { useTerminalStore } from "../state";
import { useProjectStore } from "../../projects/api/projectStore";
import { useSettingsStore } from "../../../shared/preferences/settingsStore";
import { useI18n } from "../../../shared/i18n/index";
import { useAppPrompt } from "../../../shared/ui/useAppPrompt";
import { VendorIcon, inferVendor } from "../../../shared/ui/VendorIcon";
import { CliToolIcon } from "../../../shared/ui/CliToolIcon";
import { resolveCliToolIconKey } from "../../../shared/lib/cliTools";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger,
} from "../../../shared/ui/context-menu";
import { ChevronDown, ChevronRight, Folder, Terminal, X } from "../../../shared/ui/homeIcons";
import type { Project } from "../../../shared/types/index";
import { PULSING_TAB_STATES, TAB_NOTIFICATION_COLORS } from "./terminalTabVisuals";
import { getWorkspanNotification, inferSessionCliToolIcon, inferSessionVendor } from "../lib/terminalTabsModel";
import {
  buildSidebarTaskGroups, type SidebarTaskGroupItem, type SidebarTaskProjectGroup,
} from "../lib/sidebarTaskGroups";
import { TERMINAL_TAB_CLOSE_REQUEST_EVENT, type TerminalTabCloseRequestDetail } from "./terminalCloseConfirm";

export interface SidebarTaskListProps {
  /** 点击任务时激活对应终端（与底部状态栏共用同一跳转入口）。 */
  onActivateSession?: (sessionId: string) => void | Promise<void>;
}

type SidebarTaskRow =
  | { kind: "group"; key: string; name: string; depth: number }
  | { kind: "project"; key: string; group: SidebarTaskProjectGroup; depth: number }
  | { kind: "task"; key: string; item: SidebarTaskGroupItem; project: Project; depth: number };

/** 把按项目树排序的项目分组展开成带分组层级标题的行序列。 */
function buildTaskRows(groups: SidebarTaskProjectGroup[]): SidebarTaskRow[] {
  const rows: SidebarTaskRow[] = [];
  let previousPath: string[] = [];
  for (const group of groups) {
    const path = group.groupPath;
    let common = 0;
    while (common < previousPath.length && common < path.length && previousPath[common] === path[common].id) {
      common += 1;
    }
    for (let index = common; index < path.length; index += 1) {
      rows.push({
        kind: "group",
        key: `g:${path.slice(0, index + 1).map((entry) => entry.id).join("/")}`,
        name: path[index].name,
        depth: index,
      });
    }
    rows.push({ kind: "project", key: `p:${group.project.id}`, group, depth: path.length });
    for (const item of group.items) {
      rows.push({ kind: "task", key: `t:${item.workspan.id}`, item, project: group.project, depth: path.length + 1 });
    }
    previousPath = path.map((entry) => entry.id);
  }
  return rows;
}

function TaskProjectRow({ project, depth, count, label }: {
  project?: Project;
  depth: number;
  count: number;
  label?: string;
}) {
  const cliIcon = resolveCliToolIconKey(project?.cli_tool);
  return (
    <div className="ui-sidebar-task-project" style={{ paddingLeft: 8 + depth * 12 }}>
      {cliIcon ? (
        <CliToolIcon icon={cliIcon} size={13} className="shrink-0" />
      ) : (
        <Folder size={13} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1 truncate">{label ?? project?.name}</span>
      <span className="ui-sidebar-task-project-count">{count}</span>
    </div>
  );
}

export function SidebarTaskList(props: SidebarTaskListProps) {
  const workspanEnabled = useSettingsStore((s) => s.workspanEnabled);
  const { position, visible } = useSettingsStore(
    useShallow((s) => ({
      position: s.workspaceLayout.workspanTabBarPosition,
      visible: s.workspaceLayout.workspanTabBarVisible,
    }))
  );
  // 顶部/底部栏模式下不挂载内容组件，避免产生常驻的 sessions / tabNotifications 订阅。
  if (!workspanEnabled || !visible || position !== "sidebar") return null;
  return <SidebarTaskListContent {...props} />;
}

function SidebarTaskListContent({ onActivateSession }: SidebarTaskListProps) {
  const { t } = useI18n();
  const { prompt, promptDialog } = useAppPrompt();
  const [collapsed, setCollapsed] = useState(false);
  const { workspans, sessions, activeSessionId, activeWorkspanId, tabNotifications } = useTerminalStore(
    useShallow((s) => ({
      workspans: s.workspans,
      sessions: s.sessions,
      activeSessionId: s.activeSessionId,
      activeWorkspanId: s.activeWorkspanId,
      tabNotifications: s.tabNotifications,
    }))
  );
  const { projects, tree } = useProjectStore(
    useShallow((s) => ({ projects: s.projects, tree: s.tree }))
  );
  const renameSession = useTerminalStore((s) => s.renameSession);
  const renameWorkspan = useTerminalStore((s) => s.renameWorkspan);

  const groups = useMemo(() => buildSidebarTaskGroups({
    workspans,
    sessions,
    projects,
    tree,
    workspanTitle: (workspan, singleSession, count) => (
      workspan.customTitle ?? singleSession?.title ?? t("terminal.workspan.title", { count })
    ),
  }), [projects, sessions, t, tree, workspans]);
  const rows = useMemo(() => buildTaskRows(groups.groups), [groups.groups]);
  const total = groups.groups.reduce((sum, group) => sum + group.items.length, 0) + groups.unbound.length;

  if (total === 0) return null;

  const requestClose = (item: SidebarTaskGroupItem) => {
    window.dispatchEvent(new CustomEvent<TerminalTabCloseRequestDetail>(TERMINAL_TAB_CLOSE_REQUEST_EVENT, {
      detail: { sessionIds: item.sessionIds },
    }));
  };

  const startRename = (item: SidebarTaskGroupItem) => {
    window.setTimeout(() => {
      void prompt({
        title: t("sidebar.tasks.renamePrompt"),
        initialValue: item.workspan.customTitle ?? item.singleSession?.title ?? "",
        placeholder: t("sidebar.tasks.renamePlaceholder"),
        allowEmpty: !item.singleSession,
      }).then((title) => {
        if (title === null) return;
        if (item.singleSession) renameSession(item.singleSession.id, title);
        else renameWorkspan(item.workspan.id, title);
      });
    }, 0);
  };

  const renderTask = (key: string, item: SidebarTaskGroupItem, project: Project | null, depth: number) => {
    const isActive = item.workspan.id === activeWorkspanId
      || (activeSessionId !== null && item.sessionIds.includes(activeSessionId));
    const notification = getWorkspanNotification(item.sessionIds, tabNotifications);
    const vendor = item.singleSession
      ? inferVendor(project?.cli_tool) ?? inferSessionVendor(item.singleSession)
      : null;
    const cliToolIcon = item.singleSession
      ? inferSessionCliToolIcon(item.singleSession, project ?? undefined)
      : null;
    const closeLabel = t("sidebar.tasks.close", { title: item.title });
    return (
      <ContextMenu key={key}>
        <ContextMenuTrigger asChild>
          <div
            className="ui-sidebar-task-row"
            data-selected={isActive ? "true" : "false"}
            style={{ paddingLeft: 8 + depth * 12 }}
            role="button"
            tabIndex={0}
            title={item.title}
            onClick={() => void onActivateSession?.(item.primarySessionId)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              void onActivateSession?.(item.primarySessionId);
            }}
          >
            <span
              className="ui-tab-runtime-dot ui-sidebar-task-dot"
              data-pulsing={PULSING_TAB_STATES.has(notification) ? "true" : "false"}
              style={{
                backgroundColor: TAB_NOTIFICATION_COLORS[notification],
                color: TAB_NOTIFICATION_COLORS[notification],
              }}
              aria-hidden="true"
            />
            {vendor ? (
              <span className="inline-flex shrink-0 items-center" aria-hidden="true">
                <VendorIcon vendor={vendor} size={14} />
              </span>
            ) : cliToolIcon ? (
              <CliToolIcon icon={cliToolIcon} size={14} className="shrink-0 text-current" />
            ) : (
              <Terminal size={14} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
            )}
            <span className="ui-sidebar-task-title">{item.title}</span>
            <button
              type="button"
              className="ui-sidebar-task-close ui-focus-ring"
              onClick={(event: ReactMouseEvent) => {
                event.stopPropagation();
                requestClose(item);
              }}
              aria-label={closeLabel}
              title={closeLabel}
            >
              <X size={12} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-44">
          <ContextMenuItem onSelect={() => startRename(item)}>{t("sidebar.tasks.rename")}</ContextMenuItem>
          <ContextMenuItem onSelect={() => requestClose(item)}>{t("sidebar.tasks.closeAction")}</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <section className="ui-sidebar-tasks" aria-label={t("sidebar.tasks.title")}>
      {promptDialog}
      <button
        type="button"
        className="ui-sidebar-tasks-header ui-focus-ring"
        onClick={() => setCollapsed((value) => !value)}
        aria-expanded={!collapsed}
        title={collapsed ? t("sidebar.tasks.expand") : t("sidebar.tasks.collapse")}
      >
        {collapsed
          ? <ChevronRight size={12} strokeWidth={2} aria-hidden="true" />
          : <ChevronDown size={12} strokeWidth={2} aria-hidden="true" />}
        <span>{t("sidebar.tasks.title")}</span>
        <span className="ui-sidebar-tasks-count">{total}</span>
      </button>
      {!collapsed && (
        <div className="ui-sidebar-tasks-body" role="list">
          {rows.map((row) => {
            if (row.kind === "group") {
              return (
                <div
                  key={row.key}
                  className="ui-sidebar-task-group-label"
                  style={{ paddingLeft: 8 + row.depth * 12 }}
                >
                  {row.name}
                </div>
              );
            }
            if (row.kind === "project") {
              return (
                <TaskProjectRow
                  key={row.key}
                  project={row.group.project}
                  depth={row.depth}
                  count={row.group.items.length}
                />
              );
            }
            return renderTask(row.key, row.item, row.project, row.depth);
          })}
          {groups.unbound.length > 0 && (
            <>
              <TaskProjectRow depth={0} count={groups.unbound.length} label={t("sidebar.tasks.unboundProject")} />
              {groups.unbound.map((item) => renderTask(`u:${item.workspan.id}`, item, null, 1))}
            </>
          )}
        </div>
      )}
    </section>
  );
}
