import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const NEW_KEYS = ["activeTabModel", "activeTabContext", "activeTabGitBranch", "activeTabGitChanges"];
// vm 内创建的对象原型与宿主不同，比较前转成普通 JSON 结构。
const plain = (value) => JSON.parse(JSON.stringify(value));

// 递归加载 TS 模块为 CommonJS，支持测试注入外部依赖桩。
function loadTs(relPath, stubs = {}, cache = new Map()) {
  const normalized = relPath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (stubs[normalized]) return stubs[normalized];
  const abs = path.resolve(root, normalized);
  if (cache.has(abs)) return cache.get(abs);
  const source = readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  cache.set(abs, exports);
  const requireFn = (id) => {
    if (id.startsWith(".")) {
      const base = path.relative(root, path.resolve(path.dirname(abs), id)).replaceAll("\\", "/");
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`];
      const found = candidates.find((item) => {
        if (stubs[item]) return true;
        try {
          return readFileSync(path.resolve(root, item)) !== undefined;
        } catch {
          return false;
        }
      });
      if (found) return loadTs(found, stubs, cache);
    }
    if (stubs[id]) return stubs[id];
    throw new Error(`missing stub for ${id} (from ${normalized})`);
  };
  runInNewContext(outputText, { exports, module: { exports }, require: requireFn });
  return exports;
}

const live = loadTs("src/features/terminal/api/terminalLiveStatus.ts", {
  "src/shared/lib/deepseekTui.ts": { isDeepSeekTuiTool: () => false },
  "src/features/terminal/api/terminalProject.ts": {
    findWorktreeByPath(worktrees, cwd) {
      if (!cwd) return null;
      return worktrees.find((item) => cwd.startsWith(item.path)) ?? null;
    },
  },
});

const CLI_ID = "11111111-1111-4111-8111-111111111111";
const baseSession = {
  id: "s1",
  kind: "pty",
  projectId: "p1",
  cliTool: "claude",
  isAgentSession: true,
  cliSessionId: CLI_ID,
  cwd: "C:\\repo",
  shell: "powershell",
  environmentType: "local",
  envVars: {},
  startupCmd: "claude",
  title: "claude",
};
const baseProject = {
  id: "p1",
  path: "C:\\repo",
  cli_tool: "claude",
  cli_config_root: "C:\\cfg",
  environment_type: "local",
};
const pathArgs = {
  claudeConfigDir: "C:\\hist-claude",
  codexConfigDir: "C:\\hist-codex",
  antigravityConfigDir: null,
};

test("resolveLiveStatusSource 覆盖三种 CLI、冻结优先与不支持的来源", () => {
  const resolve = (input) => live.resolveLiveStatusSource(input);
  assert.equal(resolve({ cliTool: "claude" }), "claude");
  assert.equal(resolve({ cliTool: "codex" }), "codex");
  assert.equal(resolve({ projectCliTool: "claude" }), "claude");
  assert.equal(resolve({ startupCmd: "codex --full-auto" }), "codex");
  assert.equal(resolve({ title: "运行 Claude Code" }), "claude");
  assert.equal(resolve({ cliTool: "C:\\Tools\\agy.cmd --sandbox" }), "antigravity");
  assert.equal(resolve({ projectCliTool: "agy" }), "antigravity");
  assert.equal(resolve({ cliTool: "codex", title: "Claude" }), "codex");
  assert.equal(resolve({ cliTool: "opencode" }), null);
  assert.equal(resolve({ startupCmd: "echo agy" }), null);
  assert.equal(resolve({}), null);
});

test("buildLiveStatusScope 本地 Claude 请求优先使用项目配置根", () => {
  const scope = live.buildLiveStatusScope({ session: baseSession, project: baseProject, pathArgs });
  assert.equal(scope.applicable, true);
  assert.equal(scope.bound, true);
  assert.equal(scope.source, "claude");
  assert.equal(scope.brandIcon, "claude-code");
  assert.equal(scope.request.source, "claude");
  assert.equal(scope.request.cliSessionId, CLI_ID);
  assert.equal(scope.request.claudeConfigDir, "C:\\cfg");
  assert.equal(scope.request.cwd, "C:\\repo");
  assert.equal(scope.request.wslDistroName, null);
  const withEnv = live.buildLiveStatusScope({
    session: { ...baseSession, envVars: { CLAUDE_CONFIG_DIR: "C:\\env-claude" } },
    project: baseProject,
    pathArgs,
  });
  assert.equal(withEnv.request.claudeConfigDir, "C:\\env-claude");
});

test("buildLiveStatusScope Codex 使用 CODEX_HOME 且未绑定时不发请求", () => {
  const codexSession = {
    ...baseSession,
    cliTool: "codex",
    startupCmd: "codex",
    title: "codex",
    envVars: { CODEX_HOME: "C:\\codex-home" },
  };
  const codexProject = { ...baseProject, cli_tool: "codex" };
  const scope = live.buildLiveStatusScope({ session: codexSession, project: codexProject, pathArgs });
  assert.equal(scope.source, "codex");
  assert.equal(scope.request.codexConfigDir, "C:\\codex-home");
  assert.equal(scope.request.claudeConfigDir, pathArgs.claudeConfigDir);
  const unbound = live.buildLiveStatusScope({
    session: { ...codexSession, cliSessionId: undefined },
    project: codexProject,
    pathArgs,
  });
  assert.equal(unbound.applicable, true);
  assert.equal(unbound.bound, false);
  assert.equal(unbound.waitingForBinding, true);
  assert.equal(unbound.request, null);
  assert.notEqual(unbound.scopeKey, scope.scopeKey);
});

test("buildLiveStatusScope WSL agy、SSH 与非 AI 会话的处理", () => {
  const agySession = {
    ...baseSession,
    id: "s-agy",
    cliTool: "agy",
    startupCmd: "agy",
    title: "agy",
    cwd: "/home/me/repo",
    shell: "wsl",
    environmentType: "wsl",
    wslDistroName: "Ubuntu",
  };
  const agyProject = { ...baseProject, cli_tool: "agy", cli_config_root: "", path: "" };
  const args = { ...pathArgs, antigravityConfigDir: "\\\\wsl.localhost\\Ubuntu\\home\\me\\.gemini\\antigravity-cli" };
  const agy = live.buildLiveStatusScope({ session: agySession, project: agyProject, pathArgs: args });
  assert.equal(agy.source, "antigravity");
  assert.equal(agy.brandIcon, "antigravity");
  assert.equal(agy.request.wslDistroName, "Ubuntu");
  assert.equal(agy.request.cwd, "/home/me/repo");
  assert.equal(agy.request.antigravityConfigDir, args.antigravityConfigDir);
  const ssh = live.buildLiveStatusScope({
    session: { ...baseSession, environmentType: "ssh", sshHostId: "h1" },
    project: { ...baseProject, environment_type: "ssh" },
    pathArgs,
  });
  assert.equal(ssh.applicable, false);
  assert.equal(ssh.request, null);
  const plain = live.buildLiveStatusScope({
    session: { ...baseSession, isAgentSession: false, cliTool: "" },
    project: { ...baseProject, cli_tool: "" },
    pathArgs,
  });
  assert.equal(plain.applicable, false);
  assert.equal(plain.request, null);
});

test("resolveLiveContextUsage 优先精确窗口并按模型表或 [1m] 兜底", () => {
  const exact = live.resolveLiveContextUsage({
    available: true,
    model: "claude-opus-4-6",
    contextTokens: 50_000,
    contextWindow: 200_000,
    reasoningEffort: null,
  });
  assert.deepEqual(plain(exact), { tokens: 50_000, limit: 200_000, percent: 25, remaining: 150_000 });
  const fallback = live.resolveLiveContextUsage({
    available: true,
    model: "claude-opus-4-6",
    contextTokens: 50_000,
    contextWindow: null,
    reasoningEffort: null,
  });
  assert.equal(fallback.limit, 1_000_000);
  assert.equal(fallback.percent, 5);
  const tagged = live.resolveLiveContextUsage({
    available: true,
    model: "deepseek-flash[1m]",
    contextTokens: 100_000,
    contextWindow: null,
    reasoningEffort: null,
  });
  assert.equal(tagged.limit, 1_000_000);
  const unknown = live.resolveLiveContextUsage({
    available: true,
    model: "local-unknown-model",
    contextTokens: 100,
    contextWindow: null,
    reasoningEffort: null,
  });
  assert.deepEqual(plain(unknown), { tokens: 100, limit: null, percent: null, remaining: null });
  assert.deepEqual(plain(live.resolveLiveContextUsage(null)), {
    tokens: null,
    limit: null,
    percent: null,
    remaining: null,
  });
});

test("formatLiveModelLabel 去前缀和日期后缀并保留容量标记", () => {
  assert.equal(live.formatLiveModelLabel("models/gemini-3-pro"), "gemini-3-pro");
  assert.equal(live.formatLiveModelLabel("claude-sonnet-4-5-20250929"), "claude-sonnet-4-5");
  assert.equal(live.formatLiveModelLabel("deepseek-flash[1m]"), "deepseek-flash[1m]");
  assert.equal(live.formatLiveModelLabel(""), "");
});

test("resolveActiveTabGitScope 候选路径顺序与 SSH/WSL 标记", () => {
  const session = { ...baseSession, cwd: "C:\\repo\\sub" };
  const worktree = { id: "w1", status: "active", path: "C:\\wt" };
  const scope = live.resolveActiveTabGitScope({
    session,
    project: baseProject,
    worktree,
  });
  assert.equal(scope.applicable, true);
  assert.deepEqual(plain(scope.candidates), ["C:\\wt", "C:\\repo", "C:\\repo\\sub"]);
  assert.equal(scope.wsl, false);
  const missing = live.resolveActiveTabGitScope({
    session,
    project: baseProject,
    worktree: { ...worktree, status: "missing" },
  });
  assert.deepEqual(plain(missing.candidates), ["C:\\repo", "C:\\repo\\sub"]);
  const samePath = live.resolveActiveTabGitScope({
    session: { ...baseSession, cwd: "" },
    project: baseProject,
    worktree: { id: "w2", status: "active", path: "C:\\repo" },
  });
  assert.deepEqual(plain(samePath.candidates), ["C:\\repo"]);
  const ssh = live.resolveActiveTabGitScope({
    session: { ...baseSession, environmentType: "ssh" },
    project: { ...baseProject, environment_type: "ssh" },
    worktree: null,
  });
  assert.equal(ssh.applicable, false);
  assert.deepEqual(plain(ssh.candidates), []);
  const wsl = live.resolveActiveTabGitScope({
    session: { ...baseSession, cwd: "", environmentType: "local" },
    project: { ...baseProject, path: "\\\\wsl.localhost\\Ubuntu\\home\\me\\repo" },
    worktree: null,
  });
  assert.equal(wsl.wsl, true);
});

test("formatGitBranchValue 输出分支与 ahead/behind 或 detached 文案", () => {
  assert.equal(
    live.formatGitBranchValue({
      branch: "main",
      upstream: "origin/main",
      ahead: 2,
      behind: 1,
      hasUpstream: true,
      detached: false,
      pendingOp: null,
    }, { detached: "游离 HEAD" }),
    "main ↑2 ↓1",
  );
  assert.equal(
    live.formatGitBranchValue({
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      hasUpstream: false,
      detached: true,
      pendingOp: null,
    }, { detached: "游离 HEAD" }),
    "游离 HEAD",
  );
  assert.equal(
    live.formatGitBranchValue({
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      hasUpstream: false,
      detached: false,
      pendingOp: null,
    }, { detached: "游离 HEAD" }),
    null,
  );
  assert.equal(live.formatGitBranchValue(null, { detached: "游离 HEAD" }), null);
});

test("信息栏新键进入设置默认可见并排在 activeTabAi 之后", () => {
  const settingsSource = readFileSync(
    new URL("../src/shared/preferences/settingsStore.ts", import.meta.url),
    "utf8",
  );
  for (const key of NEW_KEYS) {
    assert.match(settingsSource, new RegExp(`\\| "${key}"`));
  }
  const keysBlock = settingsSource.match(/TERMINAL_STATUS_BAR_ITEM_KEYS[^=]*=\s*\[([\s\S]*?)\];/)?.[1] ?? "";
  const keys = [...keysBlock.matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]);
  assert.equal(keys.length, 20);
  const start = keys.indexOf("activeTabAi");
  assert.deepEqual(keys.slice(start, start + 5), ["activeTabAi", ...NEW_KEYS]);
  const defaultsBlock = settingsSource.match(/terminalStatusBarVisibility: \{([\s\S]*?)\n  \},/)?.[1] ?? "";
  for (const key of NEW_KEYS) {
    assert.match(defaultsBlock, new RegExp(`${key}: true`));
  }
  assert.match(settingsSource, /migrateTerminalStatusBarVisibility/);
  assert.match(settingsSource, /migrateTerminalStatusBarOrder/);
});

test("状态栏条目元数据与中英文文案键齐全", () => {
  const iconStub = {};
  const items = loadTs("src/features/terminal/api/terminalStatusBarItems.ts", {
    "lucide-react": new Proxy(iconStub, {
      get: () => () => null,
    }),
  });
  const zh = loadTs("src/shared/i18n/messages/settings.zh-CN.ts").zh;
  const en = loadTs("src/shared/i18n/messages/settings.en-US.ts").en;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of NEW_KEYS) {
    const meta = items.TERMINAL_STATUS_BAR_ITEM_META[key];
    assert.ok(meta, `missing meta for ${key}`);
    assert.equal(meta.group, "ai");
    assert.ok(zh[meta.labelKey], `missing zh label ${meta.labelKey}`);
    assert.ok(zh[meta.descriptionKey], `missing zh description ${meta.descriptionKey}`);
    assert.ok(en[meta.labelKey], `missing en label ${meta.labelKey}`);
    assert.ok(en[meta.descriptionKey], `missing en description ${meta.descriptionKey}`);
  }
  const needs = items.resolveActiveTabStatusBarNeeds([
    "activeTabModel",
    "activeTabContext",
    "activeTabGitBranch",
    "activeTabGitChanges",
    "activeTabAi",
    "cpu",
  ]);
  assert.deepEqual(plain(needs), { ai: true, model: true, context: true, gitBranch: true, gitChanges: true });
  const none = items.resolveActiveTabStatusBarNeeds(["cpu"]);
  assert.deepEqual(plain(none), { ai: false, model: false, context: false, gitBranch: false, gitChanges: false });
});

test("信息栏接线：面板会话透传、buildModel 分支与后端命令注册", () => {
  const tabsView = readFileSync(
    new URL("../src/features/terminal/components/TerminalTabsView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(tabsView, /<TerminalStatusBar[\s\S]*?session=\{panelSession\}/);
  const bar = readFileSync(
    new URL("../src/features/terminal/components/TerminalStatusBar.tsx", import.meta.url),
    "utf8",
  );
  for (const key of NEW_KEYS) {
    assert.match(bar, new RegExp(`case "${key}":`));
  }
  assert.doesNotMatch(bar, /state\.activeSessionId/);
  assert.match(bar, /useActiveTabLiveStatus/);
  assert.match(bar, /useActiveTabGitStatus/);
  const lib = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
  assert.match(lib, /commands::history::history_live_session_status/);
  assert.match(lib, /commands::git::summary::git_live_status/);
  const liveHook = readFileSync(
    new URL("../src/features/terminal/hooks/useActiveTabLiveStatus.ts", import.meta.url),
    "utf8",
  );
  assert.match(liveHook, /fetchLiveSessionStatus/);
  assert.match(liveHook, /statsPanelRefreshSeq|refreshSeq/);
  const gitHook = readFileSync(
    new URL("../src/features/terminal/hooks/useActiveTabGitStatus.ts", import.meta.url),
    "utf8",
  );
  assert.match(gitHook, /fetchGitLiveStatus/);
  assert.match(gitHook, /notRepository/);
});
