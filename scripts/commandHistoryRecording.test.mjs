import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "./helpers/readComposedSource.mjs";
import { fuzzyMatch } from "../src/shared/lib/fuzzyMatch.ts";

const inputSource = readFileSync(new URL("../src/features/terminal/hooks/useTerminalInput.ts", import.meta.url), "utf8");
const controllerSource = readFileSync(new URL("../src/features/terminal/hooks/useXTermController.ts", import.meta.url), "utf8");
const viewSource = readFileSync(new URL("../src/features/terminal/components/XTermView.tsx", import.meta.url), "utf8");
const panelSource = readFileSync(new URL("../src/features/terminal/components/TerminalCommandSearchPanel.tsx", import.meta.url), "utf8");
const suggestionsSource = readFileSync(new URL("../src/shared/lib/terminalInputSuggestions.ts", import.meta.url), "utf8");
const settingsSource = readFileSync(new URL("../src/shared/preferences/settingsStore.ts", import.meta.url), "utf8");
const shortcutPageSource = readFileSync(new URL("../src/features/settings/components/pages/ShortcutSettingsPage.tsx", import.meta.url), "utf8");
const i18nSource = readFileSync(new URL("../src/shared/i18n/index.ts", import.meta.url), "utf8");

test("submitted terminal commands are recorded into command history again", () => {
  assert.match(inputSource, /useCommandHistoryStore\.getState\(\)\.addCommand\(projectId, command\.trim\(\)\)/);
  assert.match(inputSource, /sessions\.find\(\(item\) => item\.id === sessionId\)\?\.projectId \?\? null/);
});

test("suggestion pipeline requests multiple candidates and feeds the list overlay", () => {
  assert.match(inputSource, /getLocalTerminalInputSuggestions\(context, \{ limit: SUGGESTION_LIST_LIMIT \}\)/);
  assert.match(inputSource, /getTerminalPathInputSuggestions\(context, \{ limit: SUGGESTION_LIST_LIMIT \}\)/);
  assert.match(inputSource, /moveSuggestionSelection: \(delta\) => moveSuggestionSelectionRef\.current\(delta\)/);
  assert.match(inputSource, /acceptSuggestionAt: \(index\) => acceptSuggestionAtRef\.current\(index\)/);
  assert.match(inputSource, /const moveSuggestionSelection = \(delta: number\) => \{/);
  assert.match(inputSource, /const acceptSuggestionAt = \(index: number\) => \{/);
  assert.match(suggestionsSource, /description: item\.description/);
  assert.match(suggestionsSource, /description: template\.description\?\.trim\(\) \|\| template\.name/);
  // 默认 limit 仍为 1，不影响其它调用方。
  assert.match(suggestionsSource, /const DEFAULT_LIMIT = 1;/);
});

test("keyboard handler navigates the suggestion list only while it is visible", () => {
  assert.match(controllerSource, /suggestionListRef\.current\s*\n?\s*&& e\.type === "keydown"/);
  assert.match(controllerSource, /moveSuggestionSelection\(e\.key === "ArrowDown" \? 1 : -1\)/);
  assert.match(controllerSource, /dismissSuggestionList\(\)/);
  assert.match(controllerSource, /setSuggestionList/);
});

test("command quick search is bound to a configurable shortcut and inserts without executing", () => {
  assert.match(settingsSource, /\| "commandHistorySearch"/);
  assert.match(settingsSource, /DEFAULT_KEYBOARD_SHORTCUTS/);
  assert.match(settingsSource, /commandHistorySearch: "Ctrl\+Shift\+R"/);
  assert.match(settingsSource, /"commandHistorySearch",/);
  assert.match(shortcutPageSource, /commandHistorySearch: "settings\.shortcuts\.action\.commandHistorySearch"/);
  assert.match(controllerSource, /keyboardShortcuts\.commandHistorySearch/);
  assert.match(controllerSource, /setCommandSearchOpen\(true\)/);
  assert.match(controllerSource, /inputSelectionRef\.current\?\.replaceCurrentInput\(command, "command_search_insert"\)/);
  assert.match(inputSource, /replaceCurrentInput: \(nextInput, stage\) => rewriteCurrentInput\(nextInput, stage\)/);
  assert.match(panelSource, /fuzzyMatch/);
  assert.match(panelSource, /getRecent\(projectId, 120\)/);
  assert.match(panelSource, /getForContext\(projectId, sessionId\)/);
  // Enter 只插入到输入行，不发送回车执行。
  assert.doesNotMatch(panelSource, /\\r/);
});

test("overlay rendering and translations exist", () => {
  assert.match(viewSource, /terminal-input-suggestion-list/);
  assert.match(viewSource, /<TerminalCommandSearchPanel/);
  assert.match(viewSource, /!commandSearchOpen/);
  assert.match(i18nSource, /"terminal\.suggestionList\.hint": "↑↓ 选择 · Tab 补全 · Esc 关闭"/);
  assert.match(i18nSource, /"terminal\.suggestionList\.hint": "↑↓ Select · Tab Complete · Esc Close"/);
  assert.match(i18nSource, /"terminal\.commandSearch\.placeholder": "搜索历史命令与模板…"/);
  assert.match(i18nSource, /"terminal\.commandSearch\.placeholder": "Search command history and templates…"/);
  assert.match(i18nSource, /"settings\.shortcuts\.action\.commandHistorySearch": "终端命令快搜"/);
  assert.match(i18nSource, /"settings\.shortcuts\.action\.commandHistorySearch": "Terminal command search"/);
});

test("shared fuzzy match keeps subsequence semantics", () => {
  assert.equal(fuzzyMatch("git status", "gts"), true);
  assert.equal(fuzzyMatch("git status", "xyz"), false);
  assert.equal(fuzzyMatch("GitStatus", ""), true);
});
