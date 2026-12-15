import type { Project, TerminalSession } from "../../../shared/types/index";

const PROMPT_TITLE_MAX_LENGTH = 72;

/** 从用户 prompt 生成标签自动标题：压缩空白，过长截断。 */
export function buildPromptSessionTitle(message: string | null | undefined): string | null {
  const trimmed = (message ?? "").trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.length <= PROMPT_TITLE_MAX_LENGTH
    ? normalized
    : `${normalized.slice(0, PROMPT_TITLE_MAX_LENGTH - 3).trimEnd()}...`;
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
 * 手动重命名（custom）与 prompt 自动命名（prompt）的标签返回 null，不参与级联。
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
