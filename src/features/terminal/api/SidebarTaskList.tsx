import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useTerminalStore } from "../state";
import { useProjectStore } from "../../projects/api/projectStore";
import { useSettingsStore } from "../../../shared/preferences/settingsStore";
import { useI18n } from "../../../shared/i18n/index";
import { useAppPrompt } from "../../../shared/ui/useAppPrompt";
import { VendorIcon, inferVendor } from "../../../shared/ui/VendorIcon";
import { CliToolIcon } from "../../../shared/ui/CliToolIcon";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger,
} from "../../../shared/ui/context-menu";
import { Terminal, X } from "../../../shared/ui/homeIcons";
import type { Project, TerminalSession, TreeNode } from "../../../shared/types/index";
import type { TerminalWorkspan } from "./terminalWorkspan";
import { PULSING_TAB_STATES, TAB_NOTIFICATION_COLORS } from "./terminalTabVisuals";
import { getWorkspanNotification, inferSessionCliToolIcon, inferSessionVendor } from "../lib/terminalTabsModel";
import { buildSidebarTaskGroups, type SidebarTaskGroupItem } from "../lib/sidebarTaskGroups";
import { TERMINAL_TAB_CLOSE_REQUEST_EVENT, type TerminalTabCloseRequestDetail } from "./terminalCloseConfirm";

export type { SidebarTaskGroupItem } from "../lib/sidebarTaskGroups";

export interface SidebarTasksData {
  enabled: boolean;
  byProject: ReadonlyMap<string, readonly SidebarTaskGroupItem[]>;
  unbound: readonly SidebarTaskGroupItem[];
}

export interface SidebarTaskActions {
  activate: (sessionId: string) => void;
  startRename: (item: SidebarTaskGroupItem) => void;
  requestClose: (item: SidebarTaskGroupItem) => void;
}

const EMPTY_WORKSPANS: TerminalWorkspan[] = [];
const EMPTY_SESSIONS: TerminalSession[] = [];
const EMPTY_PROJECTS: Project[] = [];
const EMPTY_TREE: TreeNode[] = [];
const EMPTY_TASKS: SidebarTasksData = {
  enabled: false,
  byProject: new Map(),
  unbound: [],
};

/** 侧边栏标签栏模式下按项目分组任务；非该模式或不可激活时返回稳定空值，不订阅热状态。 */
export function useSidebarTasks(canActivate: boolean): SidebarTasksData {
  const { t } = useI18n();
  const sidebarMode = useSettingsStore((state) => (
    state.workspanEnabled
    && state.workspaceLayout.workspanTabBarVisible
    && state.workspaceLayout.workspanTabBarPosition === "sidebar"
  ));
  const active = sidebarMode && canActivate;
  const workspans = useTerminalStore((state) => (active ? state.workspans : EMPTY_WORKSPANS));
  const sessions = useTerminalStore((state) => (active ? state.sessions : EMPTY_SESSIONS));
  const projects = useProjectStore((state) => (active ? state.projects : EMPTY_PROJECTS));
  const tree = useProjectStore((state) => (active ? state.tree : EMPTY_TREE));
  const groups = useMemo(() => {
    if (!active) return null;
    return buildSidebarTaskGroups({
      workspans,
      sessions,
      projects,
      tree,
      workspanTitle: (workspan, singleSession, count) => (
        workspan.customTitle ?? singleSession?.title ?? t("terminal.workspan.title", { count })
      ),
    });
  }, [active, projects, sessions, t, tree, workspans]);
  return useMemo(() => {
    if (!groups) return EMPTY_TASKS;
    const byProject = new Map<string, SidebarTaskGroupItem[]>();
    for (const group of groups.groups) byProject.set(group.project.id, group.items);
    return { enabled: true, byProject, unbound: groups.unbound };
  }, [groups]);
}

/** 共享任务行操作与重命名弹窗宿主；actions 引用稳定，不随任务列表变化。 */
export function useSidebarTaskController(
  onActivateSession?: (sessionId: string) => void | Promise<void>,
) {
  const { t } = useI18n();
  const { prompt, promptDialog } = useAppPrompt();
  const actions = useMemo<SidebarTaskActions>(() => ({
    activate: (sessionId) => {
      void onActivateSession?.(sessionId);
    },
    requestClose: (item) => {
      const detail: TerminalTabCloseRequestDetail = { sessionIds: item.sessionIds };
      window.dispatchEvent(new CustomEvent<TerminalTabCloseRequestDetail>(
        TERMINAL_TAB_CLOSE_REQUEST_EVENT,
        { detail },
      ));
    },
    startRename: (item) => {
      window.setTimeout(() => {
        void prompt({
          title: t("sidebar.tasks.renamePrompt"),
          initialValue: item.workspan.customTitle ?? item.singleSession?.title ?? "",
          placeholder: t("sidebar.tasks.renamePlaceholder"),
          allowEmpty: !item.singleSession,
        }).then((title) => {
          if (title === null) return;
          const store = useTerminalStore.getState();
          if (item.singleSession) store.renameSession(item.singleSession.id, title);
          else store.renameWorkspan(item.workspan.id, title);
        });
      }, 0);
    },
  }), [onActivateSession, prompt, t]);
  return { actions, promptDialog };
}

const SidebarTaskActionsContext = createContext<SidebarTaskActions | null>(null);

export function SidebarTaskActionsProvider({
  actions,
  children,
}: {
  actions: SidebarTaskActions;
  children: ReactNode;
}) {
  return (
    <SidebarTaskActionsContext.Provider value={actions}>
      {children}
    </SidebarTaskActionsContext.Provider>
  );
}

interface SidebarTaskRowProps {
  item: SidebarTaskGroupItem;
  project: Project | null;
  depth: number;
  compact: boolean;
  treeKey?: string;
  focused?: boolean;
  onFocus?: (key: string) => void;
}

// 任务行嵌入项目树时作为 treeitem；未绑定项目列表中降级为普通按钮行。
function SidebarTaskRow({
  item,
  project,
  depth,
  compact,
  treeKey,
  focused = false,
  onFocus,
}: SidebarTaskRowProps) {
  const { t } = useI18n();
  const actions = useContext(SidebarTaskActionsContext);
  const activeSessionId = useTerminalStore((state) => state.activeSessionId);
  const activeWorkspanId = useTerminalStore((state) => state.activeWorkspanId);
  const notification = useTerminalStore((state) => getWorkspanNotification(item.sessionIds, state.tabNotifications));
  const isActive = item.workspan.id === activeWorkspanId
    || (activeSessionId !== null && item.sessionIds.includes(activeSessionId));
  const vendor = item.singleSession
    ? inferVendor(project?.cli_tool) ?? inferSessionVendor(item.singleSession)
    : null;
  const cliToolIcon = item.singleSession
    ? inferSessionCliToolIcon(item.singleSession, project ?? undefined)
    : null;
  const closeLabel = t("sidebar.tasks.close", { title: item.title });
  const indentBase = compact ? 6 : 8;
  const indentStep = compact ? 14 : 16;
  const paddingLeft = indentBase + depth * indentStep;
  const activate = () => {
    if (treeKey) onFocus?.(treeKey);
    actions?.activate(item.primarySessionId);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role={treeKey ? "treeitem" : "button"}
          data-tree-key={treeKey}
          aria-level={treeKey ? depth + 1 : undefined}
          aria-selected={treeKey ? isActive : undefined}
          tabIndex={treeKey ? (focused ? 0 : -1) : 0}
          onFocus={treeKey ? () => onFocus?.(treeKey) : undefined}
          onClick={activate}
          onKeyDown={treeKey ? undefined : (event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            activate();
          }}
          title={item.title}
        >
          <div
            className={`ui-tree-node ui-tree-project ui-focus-ring flex items-center rounded-lg cursor-pointer group/item ${
              compact ? "gap-1.5 py-1 text-[12px]" : "gap-2 py-1.5 text-[13px]"
            }`}
            data-selected={isActive ? "true" : "false"}
            style={{ paddingLeft, paddingRight: compact ? 8 : 10 }}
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
            <span
              className="ui-tree-item-actions flex shrink-0 items-center gap-0.5"
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="icon-btn ui-sidebar-task-close"
                aria-label={closeLabel}
                title={closeLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  actions?.requestClose(item);
                }}
              >
                <X size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </span>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <ContextMenuItem onSelect={() => actions?.startRename(item)}>{t("sidebar.tasks.rename")}</ContextMenuItem>
        <ContextMenuItem onSelect={() => actions?.requestClose(item)}>{t("sidebar.tasks.closeAction")}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** 项目树内的任务子行列表：键与焦点路径使用 t:<workspanId>。 */
export function SidebarProjectTaskList({
  project,
  items,
  depth,
  compact,
  focusedNodeKey,
  onFocusNode,
}: {
  project: Project;
  items: readonly SidebarTaskGroupItem[];
  depth: number;
  compact: boolean;
  focusedNodeKey: string | null;
  onFocusNode: (key: string) => void;
}) {
  return (
    <>
      {items.map((item) => {
        const treeKey = `t:${item.workspan.id}`;
        return (
          <SidebarTaskRow
            key={item.workspan.id}
            item={item}
            project={project}
            depth={depth}
            compact={compact}
            treeKey={treeKey}
            focused={focusedNodeKey === treeKey}
            onFocus={onFocusNode}
          />
        );
      })}
    </>
  );
}

/** 没有归属项目的任务放在项目树底部，不重复生成项目层级。 */
export function SidebarUnboundTaskList({
  items,
  compact,
}: {
  items: readonly SidebarTaskGroupItem[];
  compact: boolean;
}) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <div className="ui-sidebar-unbound-tasks" role="group" aria-label={t("sidebar.tasks.unboundProject")}>
      <div className="ui-sidebar-task-group-label">{t("sidebar.tasks.unboundProject")}</div>
      {items.map((item) => (
        <SidebarTaskRow
          key={item.workspan.id}
          item={item}
          project={null}
          depth={0}
          compact={compact}
        />
      ))}
    </div>
  );
}
