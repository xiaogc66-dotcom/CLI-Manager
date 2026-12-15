import { useEffect, useMemo, useRef, useState } from "react";
import { getHistoryPathArgs, type HistoryPathArgs } from "../../history/api/historyPathArgs";
import {
  fetchLiveSessionStatus,
  type LiveSessionStatus,
  type LiveStatusSource,
} from "../../history/api/liveSessionStatus";
import type { Project, TerminalSession } from "../../../shared/types/index";
import type { CliToolIconKey } from "../../../shared/lib/cliTools";
import { logWarn } from "../../../shared/platform/logger";
import {
  buildLiveStatusScope,
  resolveLiveContextUsage,
  type LiveContextUsage,
} from "../api/terminalLiveStatus";

const STATUS_CACHE_MAX = 12;
const FAST_POLL_MS = 2_000;
const STEADY_POLL_MS = 5_000;
const FAST_POLL_WINDOW_MS = 30_000;
const EMPTY_PATH_ARGS: HistoryPathArgs = {
  claudeConfigDir: null,
  codexConfigDir: null,
  grokSessionRoot: null,
  kimiConfigDir: null,
  antigravityConfigDir: null,
};

const liveStatusCache = new Map<string, LiveSessionStatus>();
const loggedErrors = new Set<string>();

export interface ActiveTabLiveStatus {
  applicable: boolean;
  bound: boolean;
  source: LiveStatusSource | null;
  brandIcon: CliToolIconKey | null;
  status: LiveSessionStatus | null;
  effort: string | null;
  context: LiveContextUsage;
}

interface UseActiveTabLiveStatusInput {
  session: TerminalSession | null;
  project: Project | null;
  worktreePath: string | null;
  needsModel: boolean;
  needsContext: boolean;
  /** activeTabAi 可见时，Codex 的推理强度来自转录，需要轮询。 */
  needsAi: boolean;
  enabled: boolean;
  /** 递增序号（statsPanelRefreshSeq），变化时立即刷新一次。 */
  refreshSeq: number;
}

function readStatusCache(scopeKey: string): LiveSessionStatus | null {
  return liveStatusCache.get(scopeKey) ?? null;
}

function writeStatusCache(scopeKey: string, status: LiveSessionStatus) {
  if (liveStatusCache.has(scopeKey)) liveStatusCache.delete(scopeKey);
  liveStatusCache.set(scopeKey, status);
  while (liveStatusCache.size > STATUS_CACHE_MAX) {
    const oldest = liveStatusCache.keys().next().value;
    if (oldest === undefined) break;
    liveStatusCache.delete(oldest);
  }
}

function sameStatus(left: LiveSessionStatus | null, right: LiveSessionStatus): boolean {
  return Boolean(left)
    && left?.available === right.available
    && left?.model === right.model
    && left?.contextTokens === right.contextTokens
    && left?.contextWindow === right.contextWindow
    && left?.reasoningEffort === right.reasoningEffort;
}

function logStatusError(scopeKey: string, error: unknown) {
  if (loggedErrors.has(scopeKey)) return;
  loggedErrors.add(scopeKey);
  logWarn(`[terminal-status-bar] live session status failed: ${String(error)}`);
}

// 按激活会话轮询本地转录尾部状态；转录未变化时后端只做一次 metadata 查询。
export function useActiveTabLiveStatus(input: UseActiveTabLiveStatusInput): ActiveTabLiveStatus {
  const {
    session,
    project,
    worktreePath,
    needsModel,
    needsContext,
    needsAi,
    enabled,
    refreshSeq,
  } = input;
  const [pathArgs, setPathArgs] = useState<HistoryPathArgs | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getHistoryPathArgs()
      .then((args) => {
        if (!cancelled) setPathArgs(args);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const scope = useMemo(
    () => buildLiveStatusScope({
      session,
      project,
      worktreePath,
      pathArgs: pathArgs ?? EMPTY_PATH_ARGS,
    }),
    [pathArgs, project, session, worktreePath],
  );
  const scopeKey = scope.scopeKey;
  const request = scope.request;
  const requestRef = useRef(request);
  requestRef.current = request;
  const pollEnabled = enabled
    && Boolean(pathArgs)
    && scope.applicable
    && (needsModel || needsContext || (needsAi && scope.source === "codex"));

  const [state, setState] = useState<{ scopeKey: string; status: LiveSessionStatus | null }>(
    () => ({ scopeKey, status: readStatusCache(scopeKey) }),
  );
  const status = state.scopeKey === scopeKey ? state.status : readStatusCache(scopeKey);
  const loadRef = useRef<() => void>(() => {});

  useEffect(() => {
    const currentRequest = requestRef.current;
    if (!pollEnabled || !currentRequest) return;
    let cancelled = false;
    let inFlight = false;
    let pending = false;
    let timer: number | null = null;
    const startedAt = Date.now();

    const nextDelay = () => {
      const cached = readStatusCache(scopeKey);
      const hasData = Boolean(cached?.available && (cached.model || cached.contextTokens));
      return !hasData && Date.now() - startedAt < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : STEADY_POLL_MS;
    };

    const load = async () => {
      if (cancelled) return;
      if (inFlight) {
        pending = true;
        return;
      }
      inFlight = true;
      try {
        const next = await fetchLiveSessionStatus(currentRequest);
        if (cancelled) return;
        writeStatusCache(scopeKey, next);
        setState((current) => {
          if (current.scopeKey !== scopeKey) return { scopeKey, status: next };
          return sameStatus(current.status, next) ? current : { scopeKey, status: next };
        });
      } catch (error) {
        if (!cancelled) logStatusError(scopeKey, error);
      } finally {
        inFlight = false;
        if (pending && !cancelled) {
          pending = false;
          void load();
        }
      }
    };

    const schedule = () => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        void load().finally(schedule);
      }, nextDelay());
    };

    loadRef.current = () => {
      void load();
    };
    void load().finally(schedule);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      loadRef.current = () => {};
    };
  }, [pollEnabled, scopeKey]);

  useEffect(() => {
    if (!pollEnabled || refreshSeq === 0) return;
    loadRef.current();
  }, [pollEnabled, refreshSeq]);

  const effort = status?.reasoningEffort?.trim() || session?.cliReasoningEffort?.trim() || null;
  const context = useMemo(() => resolveLiveContextUsage(status), [status]);

  return useMemo(() => ({
    applicable: scope.applicable,
    bound: scope.bound,
    source: scope.source,
    brandIcon: scope.brandIcon,
    status,
    effort,
    context,
  }), [context, effort, scope.applicable, scope.bound, scope.brandIcon, scope.source, status]);
}
