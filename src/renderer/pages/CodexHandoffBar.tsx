import { useEffect, useRef, useState } from "react";
import type { SpellbookApi } from "../../shared/contracts.js";

const explain = (value: unknown) => String(value instanceof Error ? value.message : value)
  .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/u, "");

export type CodexHandoffBarProps = {
  api: SpellbookApi;
  title?: string;
  description?: string;
  projectRoot?: string;
  projectName?: string;
  pluginId?: string;
  prompt?: string;
  disabled?: boolean;
  onStatus?: (message: string) => void;
  onError?: (error: string) => void;
};

type LaunchKind = "project" | "thread" | "plugin";
type CopyKind = "prompt" | "path";

export function CodexHandoffBar({
  api,
  title,
  description,
  projectRoot,
  projectName,
  pluginId,
  prompt,
  disabled = false,
  onStatus,
  onError,
}: CodexHandoffBarProps) {
  const [launching, setLaunching] = useState<LaunchKind | null>(null);
  const [copied, setCopied] = useState<CopyKind | null>(null);
  const [inlineStatus, setInlineStatus] = useState("");
  const [inlineError, setInlineError] = useState("");
  const copyTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
  }, []);

  const hasActions = Boolean(projectRoot || prompt || pluginId);
  if (!hasActions) return null;

  const isDisabled = disabled || launching !== null;
  const compact = title === "" || (title === undefined && !description && !prompt);
  const heading = title ?? "Use in Codex";

  function reportStatus(message: string) {
    setInlineError("");
    if (onStatus) {
      setInlineStatus("");
      onStatus(message);
    } else {
      setInlineStatus(message);
    }
  }

  function reportError(message: string) {
    setInlineStatus("");
    if (onError) {
      setInlineError("");
      onError(message);
    } else {
      setInlineError(message);
    }
  }

  async function launch(kind: LaunchKind) {
    setLaunching(kind);
    setInlineError("");
    setInlineStatus("");
    try {
      const request = kind === "project"
        ? { projectRoot, prompt }
        : kind === "thread"
          ? { prompt }
          : { pluginId };
      const result = await api.openInCodex(request);
      const fallback = kind === "project" && projectName
        ? `Opened ${projectName} in Codex.`
        : result.launched ? "Opened in Codex." : "Codex handoff ready.";
      reportStatus(result.detail || fallback);
    } catch (value) {
      reportError(explain(value));
    } finally {
      setLaunching(null);
    }
  }

  async function copyText(kind: CopyKind, text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => {
        setCopied(current => (current === kind ? null : current));
        copyTimer.current = null;
      }, 2000);
      reportStatus(`${label} copied to clipboard.`);
    } catch (value) {
      reportError(explain(value));
    }
  }

  const actions = (
    <div className="row-actions">
      {projectRoot && (
        <button
          type="button"
          className="primary"
          disabled={isDisabled}
          aria-label={projectName ? `Open ${projectName} in Codex` : undefined}
          onClick={() => void launch("project")}
        >
          {launching === "project" ? "Opening…" : "Open in Codex"}
        </button>
      )}
      {prompt && (
        <button
          type="button"
          className={projectRoot ? undefined : "primary"}
          disabled={isDisabled}
          onClick={() => void launch("thread")}
        >
          {launching === "thread" ? "Opening…" : "New Codex thread"}
        </button>
      )}
      {pluginId && !projectRoot && (
        <button
          type="button"
          className={prompt ? undefined : "primary"}
          disabled={isDisabled}
          onClick={() => void launch("plugin")}
        >
          {launching === "plugin" ? "Opening…" : "Open plugin in Codex"}
        </button>
      )}
      {prompt && (
        <button
          type="button"
          disabled={isDisabled}
          onClick={() => void copyText("prompt", prompt, "Prompt")}
        >
          {copied === "prompt" ? "Copied" : "Copy prompt"}
        </button>
      )}
      {projectRoot && (
        <button
          type="button"
          disabled={isDisabled}
          onClick={() => void copyText("path", projectRoot, "Project path")}
        >
          {copied === "path" ? "Copied" : "Copy path"}
        </button>
      )}
    </div>
  );

  if (compact) {
    return (
      <div>
        {actions}
        {inlineError && <p className="notice error lower" role="alert">{inlineError}</p>}
        {inlineStatus && <p className="quiet" role="status">{inlineStatus}</p>}
      </div>
    );
  }

  return (
    <div className="sample">
      <strong>{heading}</strong>
      {description && <p className="quiet">{description}</p>}
      {prompt && <code className="path">{prompt}</code>}
      <div className={prompt || description ? "actions" : "row-actions"}>
        {actions}
      </div>
      {inlineError && <p className="notice error lower" role="alert">{inlineError}</p>}
      {inlineStatus && <p className="quiet lower" role="status">{inlineStatus}</p>}
    </div>
  );
}
