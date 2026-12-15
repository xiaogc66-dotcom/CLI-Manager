import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useI18n } from "../../../shared/i18n/index";
import { SessionTranscriptContent } from "./SessionTranscriptContent";

interface ReasoningBlockProps {
  text: string;
  /** 搜索命中或定位到该消息时自动展开一次。 */
  forceOpen?: boolean;
  query?: string;
  variant?: "history" | "terminal";
  terminalCodeTheme?: "light" | "dark";
  className?: string;
}

/** 思考过程折叠块：默认收起为一行标题与字数，点击展开/收起正文。 */
export function ReasoningBlock({
  text,
  forceOpen = false,
  query,
  variant = "history",
  terminalCodeTheme,
  className,
}: ReasoningBlockProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);
  const toggleTitle = t(open ? "history.detail.reasoningCollapse" : "history.detail.reasoningExpand");
  return (
    <div
      className={`ui-reasoning-block${className ? ` ${className}` : ""}`}
      data-open={open ? "true" : "false"}
      data-variant={variant}
    >
      <button
        type="button"
        className="ui-reasoning-block-toggle ui-focus-ring"
        aria-expanded={open}
        title={toggleTitle}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="ui-reasoning-block-chevron" aria-hidden="true">
          <ChevronRight
            size={12}
            strokeWidth={2}
            style={{ transition: "transform 150ms", transform: open ? "rotate(90deg)" : "rotate(0)" }}
          />
        </span>
        <span className="ui-reasoning-block-title">{t("history.detail.part.reasoning")}</span>
        <span className="ui-reasoning-block-meta">
          {t("history.detail.reasoningChars", { count: text.length })}
        </span>
      </button>
      {open && (
        <div className="ui-reasoning-block-body">
          <SessionTranscriptContent
            content={text}
            query={query}
            variant={variant}
            terminalCodeTheme={terminalCodeTheme}
          />
        </div>
      )}
    </div>
  );
}
