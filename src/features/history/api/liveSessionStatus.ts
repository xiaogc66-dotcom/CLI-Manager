import { invoke } from "@tauri-apps/api/core";

export type LiveStatusSource = "claude" | "codex" | "antigravity";

export interface LiveSessionStatusRequest {
  source: LiveStatusSource;
  cliSessionId: string;
  cwd?: string | null;
  claudeConfigDir?: string | null;
  codexConfigDir?: string | null;
  antigravityConfigDir?: string | null;
  wslDistroName?: string | null;
}

export interface LiveSessionStatus {
  available: boolean;
  model: string | null;
  contextTokens: number | null;
  contextWindow: number | null;
  reasoningEffort: string | null;
}

const EMPTY_STATUS: LiveSessionStatus = {
  available: false,
  model: null,
  contextTokens: null,
  contextWindow: null,
  reasoningEffort: null,
};

function positiveInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const floored = Math.floor(value);
  return floored > 0 ? floored : null;
}

function textValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

export function normalizeLiveSessionStatus(raw: unknown): LiveSessionStatus {
  if (typeof raw !== "object" || raw === null) return EMPTY_STATUS;
  const record = raw as Record<string, unknown>;
  if (record.available !== true) return EMPTY_STATUS;
  return {
    available: true,
    model: textValue(record.model),
    contextTokens: positiveInt(record.contextTokens),
    contextWindow: positiveInt(record.contextWindow),
    reasoningEffort: textValue(record.reasoningEffort),
  };
}

export async function fetchLiveSessionStatus(
  request: LiveSessionStatusRequest,
): Promise<LiveSessionStatus> {
  const raw = await invoke<unknown>("history_live_session_status", { request });
  return normalizeLiveSessionStatus(raw);
}
