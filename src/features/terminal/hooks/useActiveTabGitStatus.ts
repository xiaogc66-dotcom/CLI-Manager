import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchGitLiveStatus,
  isNotGitRepositoryError,
  isPathNotFoundError,
  type GitStatusSummary,
} from "../../git/api/liveGitStatus";
import type {
  GitBranchStatus,
  Project,
  TerminalSession,
  WorktreeRecord,
} from "../../../shared/types/index";
import { logWarn } from "../../../shared/platform/logger";
import { resolveActiveTabGitScope } from "../api/terminalLiveStatus";

const GIT_CACHE_MAX = 12;
// 完整工作区 libgit2 status 扫描在大仓库上耗时可达秒级，轮询间隔与 Git 面板后台刷新保持一致。
const NATIVE_POLL_MS = 15_000;
const WSL_POLL_MS = 30_000;

interface CachedGitStatus {
  branch: GitBranchStatus | null;
  changes: GitStatusSummary | null;
  notRepository: boolean;
}

const EMPTY_GIT_STATUS: CachedGitStatus = {
  branch: null,
  changes: null,
  notRepository: false,
};

const gitStatusCache = new Map<string, CachedGitStatus>();
const loggedErrors = new Set<string>();

export interface ActiveTabGitStatus extends CachedGitStatus {
  applicable: boolean;
}

interface UseActiveTabGitStatusInput {
  session: TerminalSession | null;
  project: Project | null;
  worktree: WorktreeRecord | null;
  needsBranch: boolean;
  needsChanges: boolean;
  enabled: boolean;
}

function readGitCache(scopeKey: string): CachedGitStatus | null {
  return gitStatusCache.get(scopeKey) ?? null;
}

function writeGitCache(scopeKey: string, value: CachedGitStatus) {
  if (gitStatusCache.has(scopeKey)) gitStatusCache.delete(scopeKey);
  gitStatusCache.set(scopeKey, value);
  while (gitStatusCache.size > GIT_CACHE_MAX) {
    const oldest = gitStatusCache.keys().next().value;
    if (oldest === undefined) break;
    gitStatusCache.delete(oldest);
  }
}

function sameBranch(left: GitBranchStatus | null, right: GitBranchStatus | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.branch === right.branch
    && left.upstream === right.upstream
    && left.ahead === right.ahead
    && left.behind === right.behind
    && left.hasUpstream === right.hasUpstream
    && left.detached === right.detached
    && left.pendingOp === right.pendingOp;
}

function sameSummary(left: GitStatusSummary | null, right: GitStatusSummary | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.staged === right.staged
    && left.unstaged === right.unstaged
    && left.untracked === right.untracked
    && left.conflicts === right.conflicts
    && left.changed === right.changed;
}

function sameGitState(left: CachedGitStatus, right: CachedGitStatus): boolean {
  return left.notRepository === right.notRepository
    && sameBranch(left.branch, right.branch)
    && sameSummary(left.changes, right.changes);
}

function logGitError(scopeKey: string, error: unknown) {
  if (loggedErrors.has(scopeKey)) return;
  loggedErrors.add(scopeKey);
  logWarn(`[terminal-status-bar] live git status failed: ${String(error)}`);
}

// 按激活会话的仓库路径轮询分支与变更计数；非 Git 仓库探测一次后停止轮询。
export function useActiveTabGitStatus(input: UseActiveTabGitStatusInput): ActiveTabGitStatus {
  const { session, project, worktree, needsBranch, needsChanges, enabled } = input;
  const scope = useMemo(
    () => resolveActiveTabGitScope({ session, project, worktree }),
    [project, session, worktree],
  );
  const scopeKey = scope.scopeKey;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const pollingEnabled = enabled && scope.applicable && (needsBranch || needsChanges);

  const [state, setState] = useState<{ scopeKey: string; value: CachedGitStatus }>(() => ({
    scopeKey,
    value: readGitCache(scopeKey) ?? EMPTY_GIT_STATUS,
  }));
  const current = state.scopeKey === scopeKey ? state.value : readGitCache(scopeKey) ?? EMPTY_GIT_STATUS;

  useEffect(() => {
    if (!pollingEnabled) return;
    if (readGitCache(scopeKey)?.notRepository) return;
    let cancelled = false;
    let inFlight = false;
    let timer: number | null = null;
    const candidates = scopeRef.current.candidates;
    const includeChanges = needsChanges;

    function schedule() {
      if (cancelled || timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void load();
      }, scopeRef.current.wsl ? WSL_POLL_MS : NATIVE_POLL_MS);
    }

    async function load() {
      if (cancelled || inFlight) return;
      inFlight = true;
      let next: CachedGitStatus | null = null;
      let stopPolling = false;
      try {
        let sawOtherError = false;
        for (const candidate of candidates) {
          try {
            const fetched = await fetchGitLiveStatus({ projectPath: candidate, includeChanges });
            if (cancelled) return;
            if (fetched) {
              next = { branch: fetched.branch, changes: fetched.changes, notRepository: false };
              break;
            }
            sawOtherError = true;
          } catch (error) {
            if (cancelled) return;
            if (isNotGitRepositoryError(error) || isPathNotFoundError(error)) continue;
            sawOtherError = true;
            logGitError(scopeKey, error);
            break;
          }
        }
        if (!next && !sawOtherError && !cancelled) {
          next = { branch: null, changes: null, notRepository: true };
          stopPolling = true;
        }
        if (!cancelled && next) {
          const cached = readGitCache(scopeKey);
          writeGitCache(scopeKey, next);
          if (next.notRepository) stopPolling = true;
          if (!cached || !sameGitState(cached, next)) {
            const resolved = next;
            setState((prev) => (
              prev.scopeKey === scopeKey && sameGitState(prev.value, resolved)
                ? prev
                : { scopeKey, value: resolved }
            ));
          }
        }
      } finally {
        inFlight = false;
      }
      if (!stopPolling) schedule();
    }

    void load();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [needsBranch, needsChanges, pollingEnabled, scopeKey]);

  return useMemo(() => ({
    applicable: scope.applicable,
    branch: current.branch,
    changes: current.changes,
    notRepository: current.notRepository,
  }), [current.branch, current.changes, current.notRepository, scope.applicable]);
}
