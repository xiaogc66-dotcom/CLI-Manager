import type {
  HistoryMessage,
  HistoryMessagePart,
  HistoryMessagePartKind,
} from "../../../shared/types/index";
import { splitPromptContext } from "../../../shared/lib/promptContext";
export { isInjectedPromptContent } from "../../../shared/lib/promptContext";

export function normalizeHistoryMessageRole(role: string): "user" | "assistant" | "other" {
  const normalized = role.toLowerCase();
  if (normalized === "user" || normalized.includes("human")) return "user";
  if (normalized === "assistant" || normalized.includes("model") || normalized.includes("llm")) return "assistant";
  return "other";
}

// 旧快照缺少分块时复用上下文包装拆分；保留混合正文和原始消息坐标。
export function fallbackHistoryMessageParts(message: HistoryMessage): HistoryMessagePart[] {
  const role = normalizeHistoryMessageRole(message.role);
  if (role === "user" || role === "assistant") return splitPromptContext(message.content);
  let kind: HistoryMessagePartKind = "unknown";
  if (message.role.toLowerCase().includes("tool")) kind = "tool_result";
  else if (message.role.toLowerCase().includes("system")) kind = "system";
  return [{ kind, content: message.content }];
}

export function effectiveHistoryMessageParts(message: HistoryMessage): HistoryMessagePart[] {
  return message.parts?.length ? message.parts : fallbackHistoryMessageParts(message);
}

// 提取消息正文：优先结构化 text 分块，旧快照无分块时回退扁平正文。
export function historyMessageTextContent(
  message: Pick<HistoryMessage, "parts" | "content">,
): string {
  if (!message.parts?.length) return message.content.trim();
  return message.parts
    .filter((part) => part.kind === "text")
    .map((part) => part.content.trim())
    .filter(Boolean)
    .join("\n\n");
}

// 提取消息中的思考过程分块；没有结构化分块或不含思考内容时返回空串。
export function historyMessageReasoningContent(
  message: Pick<HistoryMessage, "parts">,
): string {
  if (!message.parts?.length) return "";
  return message.parts
    .filter((part) => part.kind === "reasoning")
    .map((part) => part.content.trim())
    .filter(Boolean)
    .join("\n\n");
}

// 提取除思考过程外的可展示内容；原始记录视图用它保留工具等正文。
export function historyMessageNonReasoningContent(
  message: Pick<HistoryMessage, "parts" | "content">,
): string {
  if (!message.parts?.length) return message.content.trim();
  const parts = message.parts.filter(
    (part) => part.kind !== "reasoning" && part.content.trim().length > 0,
  );
  if (parts.length === 0) return "";
  return parts.map((part) => part.content.trim()).join("\n");
}

// 是否只有思考过程、没有其他正文（CLI 常把思考单独写成一条 assistant 行）。
export function isReasoningOnlyHistoryMessage(message: Pick<HistoryMessage, "parts">): boolean {
  if (!message.parts?.length) return false;
  const hasReasoning = message.parts.some(
    (part) => part.kind === "reasoning" && part.content.trim().length > 0,
  );
  const hasOther = message.parts.some(
    (part) => part.kind !== "reasoning" && part.content.trim().length > 0,
  );
  return hasReasoning && !hasOther;
}

// 助手回答只认带正文 text 分块的消息；旧快照无分块时回退扁平正文。
export function isAssistantAnswerMessage(
  message: Pick<HistoryMessage, "role" | "parts" | "content">,
): boolean {
  return normalizeHistoryMessageRole(message.role) === "assistant"
    && historyMessageTextContent(message).length > 0;
}

export function isConversationVisibleMessage(message: HistoryMessage): boolean {
  const role = normalizeHistoryMessageRole(message.role);
  if (role !== "user" && role !== "assistant") return false;
  return effectiveHistoryMessageParts(message).some(
    (part) => part.kind === "text" && part.content.trim().length > 0,
  );
}

export function conversationText(message: HistoryMessage): string {
  return effectiveHistoryMessageParts(message)
    .filter((part) => part.kind === "text")
    .map((part) => part.content.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();
}
