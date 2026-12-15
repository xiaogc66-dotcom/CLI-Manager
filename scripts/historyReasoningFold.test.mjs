import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const compiled = await build({
  entryPoints: ["src/features/history/lib/historyConversation.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const conversation = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`
);

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("思考过程单独成行时不算助手回答，旧快照无分块时回退扁平正文", () => {
  const thinkingRow = {
    role: "assistant",
    content: "先分析一下需求",
    parts: [{ kind: "reasoning", content: "先分析一下需求" }],
  };
  const answerRow = {
    role: "assistant",
    content: "已完成",
    parts: [{ kind: "text", content: "已完成" }],
  };
  const mixedRow = {
    role: "assistant",
    content: "已完成",
    parts: [
      { kind: "reasoning", content: "先分析一下需求" },
      { kind: "text", content: "已完成" },
    ],
  };
  const toolRow = {
    role: "assistant",
    content: "{\"command\":\"ls\"}",
    parts: [{ kind: "tool_call", content: "{\"command\":\"ls\"}" }],
  };
  const legacyRow = { role: "assistant", content: "旧快照回答" };

  assert.equal(conversation.historyMessageTextContent(thinkingRow), "");
  assert.equal(conversation.historyMessageTextContent(answerRow), "已完成");
  assert.equal(conversation.historyMessageTextContent(mixedRow), "已完成");
  assert.equal(conversation.historyMessageTextContent(toolRow), "");
  assert.equal(conversation.historyMessageTextContent(legacyRow), "旧快照回答");
  assert.equal(
    conversation.historyMessageReasoningContent(thinkingRow),
    "先分析一下需求",
  );
  assert.equal(conversation.historyMessageReasoningContent(mixedRow), "先分析一下需求");
  assert.equal(conversation.historyMessageReasoningContent(answerRow), "");
  assert.equal(conversation.historyMessageNonReasoningContent(mixedRow), "已完成");
  assert.equal(conversation.historyMessageNonReasoningContent(thinkingRow), "");
  assert.equal(conversation.historyMessageNonReasoningContent(toolRow), "{\"command\":\"ls\"}");

  assert.equal(conversation.isReasoningOnlyHistoryMessage(thinkingRow), true);
  assert.equal(conversation.isReasoningOnlyHistoryMessage(mixedRow), false);
  assert.equal(conversation.isReasoningOnlyHistoryMessage(answerRow), false);
  assert.equal(conversation.isReasoningOnlyHistoryMessage(legacyRow), false);

  assert.equal(conversation.isAssistantAnswerMessage(thinkingRow), false);
  assert.equal(conversation.isAssistantAnswerMessage(toolRow), false);
  assert.equal(conversation.isAssistantAnswerMessage(answerRow), true);
  assert.equal(conversation.isAssistantAnswerMessage(mixedRow), true);
  assert.equal(conversation.isAssistantAnswerMessage(legacyRow), true);
  assert.equal(conversation.isAssistantAnswerMessage({ role: "user", content: "提问" }), false);
});

test("各对话视图接入统一回答口径与默认折叠的思考过程块", () => {
  const preview = read("../src/features/terminal/components/TerminalMarkdownPreview.tsx");
  const answerSelect = read("../src/features/terminal/components/MarkdownPreviewAnswerSelect.tsx");
  const detail = read("../src/features/history/components/SessionDetailPane.tsx");
  const reasoningBlock = read("../src/features/history/api/ReasoningBlock.tsx");
  const replayModel = read("../src/features/terminal/components/replayProgressModel.ts");
  const replayPanel = read("../src/features/terminal/components/SessionReplayPanel.tsx");
  const css = read("../src/styles/components/history-messages.css");
  const zh = read("../src/shared/i18n/messages/history.zh-CN.ts");
  const en = read("../src/shared/i18n/messages/history.en-US.ts");

  // Markdown 预览只把含正文 text 分块的消息当回答，并折叠同行思考块。
  assert.match(preview, /isAssistantAnswerMessage\(message\)/);
  assert.match(preview, /reasoning: historyMessageReasoningContent\(message\) \|\| null/);
  assert.match(preview, /<ReasoningBlock[\s\S]*?text=\{selectedMessage\.reasoning\}/);
  assert.match(answerSelect, /reasoning\?: string \| null/);

  // 原文记录：思考过程单独成行时只显示折叠块，不再展开整段文字。
  assert.match(detail, /const reasoningContent = historyMessageReasoningContent\(message\)/);
  assert.match(detail, /const reasoningOnly = isReasoningOnlyHistoryMessage\(message\)/);
  assert.match(detail, /<ReasoningBlock text=\{reasoningContent\} forceOpen=\{forceOpen\}/);
  assert.match(detail, /\{!reasoningOnly && \(/);
  assert.match(detail, /const collapsible = !reasoningOnly && shouldCollapseMessage\(message, displayContent\)/);

  // 折叠块默认收起，点击切换并支持搜索命中时自动展开。
  assert.match(reasoningBlock, /const \[open, setOpen\] = useState\(false\)/);
  assert.match(reasoningBlock, /aria-expanded=\{open\}/);
  assert.match(reasoningBlock, /onClick=\{\(\) => setOpen\(\(value\) => !value\)\}/);
  assert.match(reasoningBlock, /if \(forceOpen\) setOpen\(true\)/);
  assert.match(reasoningBlock, /history\.detail\.part\.reasoning/);
  assert.match(reasoningBlock, /history\.detail\.reasoningChars/);

  // 回放回复不再取最后一条 assistant 原始文本（可能是思考或工具行）。
  assert.match(replayModel, /historyMessageTextContent\(message\)\.length > 0/);
  assert.doesNotMatch(replayModel, /assistantMessages\[assistantMessages\.length - 1\]\?\.content/);
  assert.match(replayPanel, /historyMessageTextContent\(answerAssistant\)/);

  assert.match(css, /\.ui-reasoning-block\s*\{/);
  assert.match(zh, /"history\.detail\.reasoningExpand": "展开思考过程"/);
  assert.match(en, /"history\.detail\.reasoningExpand": "Expand reasoning"/);
});
