import { invoke } from "@tauri-apps/api/core";
import { useSettingsStore } from "../../../shared/preferences/settingsStore";
import { normalizeGeneratedSessionTitle } from "./sessionAutoTitle";

/** 复用历史会话智能命名的 Provider/模型/开关配置判断是否可生成终端标签标题。 */
export function isTerminalSmartTitleConfigured(): boolean {
  const settings = useSettingsStore.getState().historySmartTitle;
  return Boolean(
    settings.enabled
    && settings.providerAppType?.trim()
    && settings.providerId?.trim()
    && settings.modelId?.trim()
  );
}

/** 使用同一套智能命名模型为首条 prompt 生成标题；未配置或开关关闭时返回 null。 */
export async function generateTerminalSmartTitle(text: string): Promise<string | null> {
  if (!isTerminalSmartTitleConfigured()) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const raw = await invoke<unknown>("terminal_title_generate", { request: { text: trimmed } });
  if (typeof raw !== "string") return null;
  return normalizeGeneratedSessionTitle(raw);
}
