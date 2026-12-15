import { inferWslDistroName, resolveWslCapabilityLocation } from "../../agents/api/agentCapabilities";
import { resolveAgentTerminalMetadata } from "../../agents/api/agentTerminal";
import type { HistoryPathArgs } from "../../history/api/historyPathArgs";
import type {
  LiveSessionStatus,
  LiveSessionStatusRequest,
  LiveStatusSource,
} from "../../history/api/liveSessionStatus";
import { resolveContextLimit } from "../../stats/api/modelPricing";
import {
  isAgyCommand,
  resolveCliToolHistorySourceId,
  resolveHistorySourceIconKey,
  type CliToolIconKey,
} from "../../../shared/lib/cliTools";
import { parseWslPath } from "../../../shared/lib/wslPaths";
import { findWorktreeByPath } from "./terminalProject";
import type {
  GitBranchStatus,
  Project,
  TerminalSession,
  WorktreeRecord,
} from "../../../shared/types/index";

export interface LiveStatusScope {
  applicable: boolean;
  bound: boolean;
  source: LiveStatusSource | null;
  brandIcon: CliToolIconKey | null;
  scopeKey: string;
  request: LiveSessionStatusRequest | null;
  waitingForBinding: boolean;
}

export interface LiveContextUsage {
  tokens: number | null;
  limit: number | null;
  percent: number | null;
  remaining: number | null;
}

export interface ActiveTabGitScope {
  applicable: boolean;
  candidates: string[];
  wsl: boolean;
  scopeKey: string;
}

// 冻结的会话 CLI 工具优先，回退启动命令/标题/项目预设推断支持的来源。
export function resolveLiveStatusSource(input: {
  cliTool?: string | null;
  startupCmd?: string | null;
  title?: string | null;
  projectCliTool?: string | null;
}): LiveStatusSource | null {
  const explicit = resolveCliToolHistorySourceId(input.cliTool)
    ?? resolveCliToolHistorySourceId(input.projectCliTool);
  if (isAgyCommand(input.startupCmd) || explicit === "antigravity") return "antigravity";
  if (explicit === "claude" || explicit === "codex") return explicit;
  if (explicit) return null;
  const haystack = `${input.startupCmd ?? ""} ${input.title ?? ""} ${input.projectCliTool ?? ""}`.toLowerCase();
  if (/\bcodex\b/.test(haystack)) return "codex";
  if (/\bclaude\b/.test(haystack)) return "claude";
  return null;
}

export function resolveLiveStatusBrandIcon(source: LiveStatusSource | null): CliToolIconKey | null {
  return source ? resolveHistorySourceIconKey(source) : null;
}

// 构造按激活会话查询转录状态所需的作用域与请求；SSH 与非 pty 会话不适用。
export function buildLiveStatusScope(input: {
  session: TerminalSession | null | undefined;
  project: Project | null | undefined;
  worktreePath?: string | null;
  pathArgs: Pick<HistoryPathArgs, "claudeConfigDir" | "codexConfigDir" | "antigravityConfigDir">;
}): LiveStatusScope {
  const { session, project, worktreePath, pathArgs } = input;
  if (!session) {
    return {
      applicable: false,
      bound: false,
      source: null,
      brandIcon: null,
      scopeKey: "none",
      request: null,
      waitingForBinding: false,
    };
  }
  const metadata = resolveAgentTerminalMetadata(session, project ?? null);
  const source = resolveLiveStatusSource({
    cliTool: session.cliTool ?? metadata.cliTool,
    startupCmd: session.startupCmd,
    title: session.title,
    projectCliTool: project?.cli_tool,
  });
  const isSsh = session.environmentType === "ssh"
    || Boolean(session.sshHostId)
    || project?.environment_type === "ssh";
  const applicable = Boolean(source)
    && metadata.isAgentSession
    && !isSsh
    && (session.kind ?? "pty") === "pty";
  const cliSessionId = session.cliSessionId?.trim() ?? "";
  const bound = applicable && Boolean(cliSessionId);
  const resolvedIcon = resolveLiveStatusBrandIcon(source);
  const scopeKey = JSON.stringify([
    session.id,
    session.kind ?? "pty",
    source ?? "",
    cliSessionId,
    session.cwd ?? "",
    session.wslDistroName ?? "",
    project?.id ?? "",
    project?.cli_config_root ?? "",
    project?.environment_type ?? "",
    worktreePath ?? "",
  ]);
  let request: LiveSessionStatusRequest | null = null;
  if (applicable && bound && source) {
    request = buildLiveStatusRequest({
      session,
      project,
      worktreePath,
      pathArgs,
      source,
      cliSessionId,
    });
  }
  return {
    applicable,
    bound,
    source,
    brandIcon: resolvedIcon,
    scopeKey,
    request,
    waitingForBinding: applicable && !bound,
  };
}

// 与实时转录读取口径一致地解析配置根、WSL 发行版与工作目录。
function buildLiveStatusRequest(input: {
  session: TerminalSession;
  project: Project | null | undefined;
  worktreePath?: string | null;
  pathArgs: Pick<HistoryPathArgs, "claudeConfigDir" | "codexConfigDir" | "antigravityConfigDir">;
  source: LiveStatusSource;
  cliSessionId: string;
}): LiveSessionStatusRequest {
  const { session, project, worktreePath, pathArgs, source, cliSessionId } = input;
  const configKey = source === "codex" ? "CODEX_HOME" : source === "claude" ? "CLAUDE_CONFIG_DIR" : null;
  const sessionConfigRoot = (configKey ? session.envVars?.[configKey]?.trim() : "") || null;
  const projectPath = worktreePath?.trim() || project?.path?.trim() || null;
  const configRoot = sessionConfigRoot || project?.cli_config_root?.trim() || null;
  const isWsl = session.environmentType === "wsl"
    || project?.environment_type === "wsl"
    || session.shell === "wsl"
    || Boolean(inferWslDistroName(session.cwd, projectPath, configRoot));
  const wsl = isWsl
    ? resolveWslCapabilityLocation({
      hookDistroName: session.wslDistroName,
      sessionCwd: session.cwd,
      projectPath,
      configRoot,
    })
    : null;
  return {
    source,
    cliSessionId,
    cwd: session.cwd?.trim() || projectPath || null,
    claudeConfigDir: source === "claude" ? (configRoot ?? pathArgs.claudeConfigDir ?? null) : (pathArgs.claudeConfigDir ?? null),
    codexConfigDir: source === "codex" ? (configRoot ?? pathArgs.codexConfigDir ?? null) : (pathArgs.codexConfigDir ?? null),
    antigravityConfigDir: pathArgs.antigravityConfigDir ?? null,
    wslDistroName: wsl?.distroName ?? null,
  };
}

// 计算上下文占用百分比与剩余量，窗口缺失时按模型价格表兜底。
export function resolveLiveContextUsage(status: LiveSessionStatus | null): LiveContextUsage {
  const tokens = status?.contextTokens ?? null;
  const limit = resolveContextLimit(status?.model ?? null, status?.contextWindow ?? null);
  const percent = tokens !== null && limit !== null && limit > 0 ? (tokens / limit) * 100 : null;
  return {
    tokens,
    limit,
    percent,
    remaining: tokens !== null && limit !== null ? Math.max(0, limit - tokens) : null,
  };
}

// 精简模型展示名：去供应商前缀与日期后缀，保留 [1m] 等容量标记。
export function formatLiveModelLabel(model: string | null | undefined): string {
  const trimmed = model?.trim() ?? "";
  if (!trimmed) return "";
  return trimmed.replace(/^models\//i, "").replace(/-\d{8}$/, "");
}

// 解析当前终端对应仓库的候选路径；Worktree 优先，missing Worktree 跳过。
export function resolveActiveTabGitScope(input: {
  session: TerminalSession | null | undefined;
  project: Project | null | undefined;
  worktree: WorktreeRecord | null | undefined;
}): ActiveTabGitScope {
  const { session, project, worktree } = input;
  const isSsh = session?.environmentType === "ssh"
    || Boolean(session?.sshHostId)
    || project?.environment_type === "ssh";
  const candidates: string[] = [];
  const push = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  if (session && !isSsh) {
    if (worktree && worktree.status !== "missing") push(worktree.path);
    push(project?.path);
    push(session.cwd);
  }
  const applicable = Boolean(session)
    && !isSsh
    && (session?.kind ?? "pty") === "pty"
    && candidates.length > 0;
  const wsl = session?.environmentType === "wsl"
    || project?.environment_type === "wsl"
    || candidates.some((candidate) => parseWslPath(candidate) !== null);
  const scopeKey = JSON.stringify([session?.id ?? "", project?.id ?? "", worktree?.id ?? "", candidates]);
  return { applicable, candidates, wsl, scopeKey };
}

// 解析当前终端对应的 Worktree：优先会话绑定的 ID，回退到 cwd 匹配。
export function resolveActiveTabWorktree(
  session: TerminalSession | null | undefined,
  worktrees: readonly WorktreeRecord[],
): WorktreeRecord | null {
  if (!session) return null;
  if (session.worktreeId) {
    const byId = worktrees.find((worktree) => worktree.id === session.worktreeId);
    if (byId) return byId;
  }
  return findWorktreeByPath([...worktrees], session.cwd) ?? null;
}

// 格式化分支展示值：分支名或 detached 文案，附 ahead/behind 后缀。
export function formatGitBranchValue(
  branch: GitBranchStatus | null,
  labels: { detached: string },
): string | null {
  if (!branch) return null;
  const base = branch.branch?.trim() || (branch.detached ? labels.detached : null);
  if (!base) return null;
  const parts = [base];
  if (branch.ahead > 0) parts.push(`↑${branch.ahead}`);
  if (branch.behind > 0) parts.push(`↓${branch.behind}`);
  return parts.join(" ");
}
