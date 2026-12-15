import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCommandHistoryStore } from "../api/commandHistoryStore";
import { useTerminalStore } from "../state";
import { useTemplateStore } from "../../prompts/api/templateStore";
import { useI18n, type TranslationKey } from "../../../shared/i18n/index";
import { fuzzyMatch } from "../../../shared/lib/fuzzyMatch";
import { Search } from "../../../shared/ui/icons";
import type { CommandHistoryEntry } from "../../../shared/types/index";

interface TerminalCommandSearchPanelProps {
  sessionId: string;
  onClose: () => void;
  onInsert: (command: string) => void;
  style?: CSSProperties;
}

interface CommandSearchEntry {
  id: string;
  command: string;
  source: "history" | "template";
  detail: string;
}

const MAX_VISIBLE_ENTRIES = 50;

const SOURCE_LABEL_KEYS: Record<CommandSearchEntry["source"], TranslationKey> = {
  history: "terminal.commandSearch.source.history",
  template: "terminal.commandSearch.source.template",
};

function formatHistoryTime(timestamp: string, language: string): string {
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(language, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 终端命令快搜：模糊搜索历史命令与命令模板，仅插入当前输入行，不自动执行。 */
export function TerminalCommandSearchPanel({
  sessionId,
  onClose,
  onInsert,
  style,
}: TerminalCommandSearchPanelProps) {
  const { t, language } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<CommandSearchEntry[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const session = useTerminalStore.getState().sessions.find((item) => item.id === sessionId);
    const projectId = session?.projectId ?? null;
    const templates = useTemplateStore.getState().getForContext(projectId, sessionId);
    const load = async () => {
      let historyEntries: CommandHistoryEntry[] = [];
      try {
        const [projectHistory, allHistory] = await Promise.all([
          projectId ? useCommandHistoryStore.getState().getRecent(projectId, 120) : Promise.resolve([]),
          useCommandHistoryStore.getState().getRecent(null, 200),
        ]);
        historyEntries = [...projectHistory, ...allHistory];
      } catch {
        historyEntries = [];
      }
      if (cancelled) return;
      const next: CommandSearchEntry[] = [];
      const seen = new Set<string>();
      for (const template of templates) {
        const command = template.command.trim();
        if (!command || seen.has(command)) continue;
        seen.add(command);
        next.push({
          id: `template:${template.id}`,
          command,
          source: "template",
          detail: template.description?.trim() || template.name,
        });
      }
      for (const entry of historyEntries) {
        const command = entry.command.trim();
        if (!command || seen.has(command)) continue;
        seen.add(command);
        next.push({
          id: `history:${entry.id}`,
          command,
          source: "history",
          detail: formatHistoryTime(entry.executed_at, language),
        });
      }
      setEntries(next);
      setLoading(false);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [language, sessionId]);

  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return entries.slice(0, MAX_VISIBLE_ENTRIES);
    return entries
      .filter((entry) => (
        fuzzyMatch(entry.command, normalizedQuery)
        || (entry.detail ? fuzzyMatch(entry.detail, normalizedQuery) : false)
      ))
      .slice(0, MAX_VISIBLE_ENTRIES);
  }, [entries, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [entries, query]);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const item = container.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const insertAt = (index: number) => {
    const entry = filtered[index];
    if (!entry) return;
    onInsert(entry.command);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setSelectedIndex((current) => (current + delta + filtered.length) % filtered.length);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      insertAt(selectedIndex);
    }
  };

  return (
    <div
      className="terminal-command-search"
      role="dialog"
      aria-label={t("terminal.commandSearch.aria")}
      style={style}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="terminal-command-search-head">
        <Search size={13} strokeWidth={1.8} aria-hidden="true" />
        <input
          ref={inputRef}
          className="terminal-command-search-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("terminal.commandSearch.placeholder")}
          aria-label={t("terminal.commandSearch.aria")}
          autoFocus
          spellCheck={false}
        />
      </div>
      <div ref={listRef} className="terminal-command-search-list" role="listbox">
        {loading ? null : filtered.length === 0 ? (
          <div className="terminal-command-search-empty">{t("terminal.commandSearch.empty")}</div>
        ) : filtered.map((entry, index) => (
          <button
            key={entry.id}
            type="button"
            role="option"
            aria-selected={index === selectedIndex}
            data-index={index}
            data-selected={index === selectedIndex ? "true" : "false"}
            className="terminal-command-search-item"
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setSelectedIndex(index)}
            onClick={() => insertAt(index)}
          >
            <span className="terminal-command-search-item-command">{entry.command}</span>
            <span className="terminal-command-search-item-detail">{entry.detail}</span>
            <span className="terminal-command-search-item-source">{t(SOURCE_LABEL_KEYS[entry.source])}</span>
          </button>
        ))}
      </div>
      <div className="terminal-command-search-footer">{t("terminal.commandSearch.hint")}</div>
    </div>
  );
}
