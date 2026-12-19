import type { Project, TerminalSession } from "../../../shared/types/index";
import { splitPromptContext } from "../../../shared/lib/promptContext";

export const PROMPT_TITLE_MAX_LENGTH = 24;
export const SMART_TITLE_MAX_LENGTH = 32;
const SMART_TITLE_INPUT_MAX_CHARS = 1000;

const LEADING_FILLER_PATTERNS: readonly RegExp[] = [
  /^(?:请问|请|麻烦|拜托|劳驾)(?:你|您)?(?:帮我|帮忙|给我)?(?:看(?:一下|看|下)?|检查(?:一下|下)?|查(?:一下|下)?|处理(?:一下|下)?)?[\s,，、:：]*/u,
  /^(?:帮我|帮忙)(?:看(?:一下|看|下)?|检查(?:一下|下)?|查(?:一下|下)?|处理(?:一下|下)?)?[\s,，、:：]*/u,
  /^可以帮(?:我|忙)[\s,，、:：]*/u,
  /^(?:我?想(?:让你|请你)?|我需要(?:你)?|我希望(?:你)?|能不能|能否)[\s,，、:：]*/u,
  /^(?:(?:please|pls|can you|could you|would you|help me|i want to|i need to|i'd like to)\b[\s,:]*)+/i,
];
const LEADING_LIST_MARKER = /^(?:[-*•>]\s+|\d+[.)、]\s+)/u;
const GREETING_ONLY = /^(?:你好|您好|嗨|哈喽|hi|hello|hey|在吗|在不在)$/i;
const TITLE_BOUNDARY_MARKS = [" ", "，", ",", "：", ":", "、", "；"] as const;

function trimTitlePunctuation(value: string): string {
  return value
    .replace(/^[\s"'`“”‘’「」《》]+/u, "")
    .replace(/[\s。！？!?；;：:，,、"'`“”‘’「」《》]+$/u, "")
    .trim();
}

/** 按句读切分，保留每句结尾标点；不使用英文句点，避免切断版本号或文件名。 */
function splitSentences(text: string): string[] {
  const result: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if ("。！？!?；;".includes(text[index]!)) {
      const segment = text.slice(start, index + 1).trim();
      if (segment) result.push(segment);
      start = index + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) result.push(tail);
  return result;
}

/** 剥离注入上下文、代码围栏、图片标记、链接与常见路径，只保留自然语言正文。 */
function stripPromptNoise(raw: string): string {
  const contextParts = splitPromptContext(raw)
    .filter((part) => part.kind === "text")
    .map((part) => part.content)
    .join("\n");
  let text = contextParts.trim() ? contextParts : raw;
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\((?:https?:|file:)[^)]*\)/gi, "$1");
  text = text.replace(/\[(?:Image|图片)[^\]]*\]/gi, " ");
  text = text.replace(/https?:\/\/[^\s，。；、）)\]】]+/gi, " ");
  text = text.replace(/[A-Za-z]:[\\/][^\s，。；、）)\]】"'`]+/g, " ");
  text = text.replace(/\\\\[^\s，。；、）)\]】"'`]+/g, " ");
  text = text.replace(/(^|\s)\/(?:[\w.@+-]+\/)+[\w.@+-]+/g, " ");
  return text.replace(/\s+/g, " ").trim();
}

function stripLeadingFillers(value: string): string {
  let current = value.replace(LEADING_LIST_MARKER, "").trim();
  for (let pass = 0; pass < 4; pass += 1) {
    let next = current;
    for (const pattern of LEADING_FILLER_PATTERNS) {
      next = next.replace(pattern, "").trim();
    }
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

/** 按字符数截断标题，优先在最近的空白或标点处断开，附省略号。 */
export function truncateTitleText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= maxLength) return trimmed;
  const cutCount = Math.max(1, maxLength - 3);
  let cut = chars.slice(0, cutCount).join("");
  const boundary = Math.max(...TITLE_BOUNDARY_MARKS.map((mark) => cut.lastIndexOf(mark)));
  if (boundary >= Math.max(6, cut.length - 8)) {
    cut = cut.slice(0, boundary);
  }
  cut = cut.replace(/[\s,，、:：;；]+$/u, "").trimEnd();
  if (!cut) cut = chars.slice(0, cutCount).join("").trimEnd();
  return `${cut}...`;
}

/** 从用户 prompt 综合提炼标签标题：清洗噪声与语气词后取首句，过长按词边界截断。 */
export function buildPromptSessionTitle(message: string | null | undefined): string | null {
  const cleaned = stripPromptNoise(message ?? "");
  if (!cleaned) return null;
  const sentences = splitSentences(cleaned);
  let title = "";
  for (const segment of sentences) {
    const stripped = stripLeadingFillers(segment).replace(LEADING_LIST_MARKER, "").trim();
    if (!stripped) continue;
    if (GREETING_ONLY.test(trimTitlePunctuation(stripped))) continue;
    if (Array.from(trimTitlePunctuation(stripped)).length < 2 && sentences.length > 1) continue;
    title = stripped;
    break;
  }
  if (!title) {
    title = stripLeadingFillers(cleaned).replace(LEADING_LIST_MARKER, "").trim();
  }
  const normalized = trimTitlePunctuation(title.replace(/\s+/g, " "));
  if (!normalized) return null;
  return truncateTitleText(normalized, PROMPT_TITLE_MAX_LENGTH);
}

/** 发送给智能命名模型的输入：去掉注入上下文、压缩空白并限制长度。 */
export function buildSmartTitleInput(message: string | null | undefined): string | null {
  const raw = (message ?? "").trim();
  if (!raw) return null;
  const contextParts = splitPromptContext(raw)
    .filter((part) => part.kind === "text")
    .map((part) => part.content)
    .join("\n")
    .trim();
  const normalized = (contextParts || raw).replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return Array.from(normalized).slice(0, SMART_TITLE_INPUT_MAX_CHARS).join("");
}

/** 规范化模型生成的标题：压缩空白、去首尾标点并限制长度。 */
export function normalizeGeneratedSessionTitle(value: string): string | null {
  const normalized = trimTitlePunctuation(value.replace(/\s+/g, " ").trim());
  if (!normalized) return null;
  return truncateTitleText(normalized, SMART_TITLE_MAX_LENGTH);
}

/** 默认标题重名时自动加序号：bankbook → bankbook 2 → bankbook 3。 */
export function uniquifySessionTitle(existingTitles: Iterable<string>, requestedTitle: string): string {
  const trimmed = requestedTitle.trim() || "Terminal";
  const titles = new Set(existingTitles);
  if (!titles.has(trimmed)) return trimmed;
  const numbered = /^(.*\S) (\d+)$/.exec(trimmed);
  // 新建终端继承带序号的活动会话标题时，沿同一序列继续编号而不是叠加序号。
  const continuesSequence = numbered !== null && titles.has(`${numbered[1]} 2`);
  const prefix = continuesSequence && numbered ? numbered[1] : trimmed;
  for (let n = 2; n < titles.size + 2; n++) {
    const candidate = `${prefix} ${n}`;
    if (!titles.has(candidate)) return candidate;
  }
  return `${prefix} ${titles.size + 2}`;
}

/**
 * 项目重命名时仍使用默认标题的终端标签要跟随项目名：保留 "名称 N" 序号。
 * 手动重命名（custom）、本地提炼（prompt）与智能命名（smart）的标签返回 null，不参与级联。
 */
export function resolveProjectRenameTabTitle(
  session: TerminalSession,
  newProjectName: string,
  projects: readonly Pick<Project, "id" | "name">[],
): string | null {
  if (session.titleSource !== undefined) return null;
  const project = session.projectId
    ? projects.find((item) => item.id === session.projectId)
    : undefined;
  const oldName = project?.name;
  if (!oldName) return null;
  if (session.title === oldName) return newProjectName;
  if (session.title.startsWith(`${oldName} `)) {
    const suffix = session.title.slice(oldName.length + 1);
    if (/^\d+$/.test(suffix)) return `${newProjectName} ${suffix}`;
  }
  return null;
}
