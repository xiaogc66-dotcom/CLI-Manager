import { invoke } from "@tauri-apps/api/core";
import type { GitBranchStatus, GitPendingOperation } from "../../../shared/types/index";

export interface GitStatusSummary {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicts: number;
  /** 按条目去重的变更文件总数（同一文件多状态只计一次）。 */
  changed: number;
}

export interface GitLiveStatus {
  branch: GitBranchStatus;
  changes: GitStatusSummary | null;
}

const PENDING_OPS: readonly GitPendingOperation[] = ["merge", "rebase", "cherry-pick", "revert"];

function countValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isPendingOp(value: unknown): value is GitPendingOperation {
  return typeof value === "string" && (PENDING_OPS as readonly string[]).includes(value);
}

export function normalizeGitLiveStatus(raw: unknown): GitLiveStatus | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as { branch?: unknown; changes?: unknown };
  if (typeof record.branch !== "object" || record.branch === null) return null;
  const branch = record.branch as Record<string, unknown>;
  const branchStatus: GitBranchStatus = {
    branch: textValue(branch.branch),
    upstream: textValue(branch.upstream),
    ahead: countValue(branch.ahead),
    behind: countValue(branch.behind),
    hasUpstream: branch.hasUpstream === true,
    detached: branch.detached === true,
    pendingOp: isPendingOp(branch.pendingOp) ? branch.pendingOp : null,
  };
  const changesRaw = record.changes;
  let changes: GitStatusSummary | null = null;
  if (typeof changesRaw === "object" && changesRaw !== null) {
    const summary = changesRaw as Record<string, unknown>;
    changes = {
      staged: countValue(summary.staged),
      unstaged: countValue(summary.unstaged),
      untracked: countValue(summary.untracked),
      conflicts: countValue(summary.conflicts),
      changed: countValue(summary.changed),
    };
  }
  return { branch: branchStatus, changes };
}

export async function fetchGitLiveStatus(input: {
  projectPath: string;
  includeChanges: boolean;
}): Promise<GitLiveStatus | null> {
  const raw = await invoke<unknown>("git_live_status", {
    request: { projectPath: input.projectPath, includeChanges: input.includeChanges },
  });
  return normalizeGitLiveStatus(raw);
}

export function isNotGitRepositoryError(error: unknown): boolean {
  const message = String(error).toLowerCase();
  return message.includes("not_git_repository")
    || message.includes("not a git repository")
    || message.includes("不是一个 git 仓库")
    || message.includes("不是 git 仓库");
}

export function isPathNotFoundError(error: unknown): boolean {
  const message = String(error);
  return message.includes("path_not_found") || message.includes("路径不存在");
}
