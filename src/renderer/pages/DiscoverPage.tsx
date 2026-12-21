import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type {
  BulkImportResult,
  DiscoveredSkill,
  DiscoveryScan,
  MarketplacePreview,
  MarketplaceSkill,
  SpellbookApi,
} from "../../shared/contracts.js";

const explain = (value: unknown) => String(value instanceof Error ? value.message : value)
  .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/u, "");

const quickTopics = ["react", "testing", "typescript", "design", "python", "security"] as const;

export type DiscoverPageProps = {
  api: SpellbookApi;
  existingSkillCount: number;
  onImported: (importedCount: number, firstSkillId?: string) => Promise<void>;
  onOpenSkill: (skillId: string) => void;
};

type DiscoverTab = "local" | "marketplace";
type StatusFilter = "all" | "ready" | "imported" | "issues";
type PreviewOverlay =
  | { kind: "local"; skill: DiscoveredSkill; markdown: string }
  | { kind: "marketplace"; preview: MarketplacePreview };

function formatInstalls(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M installs`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k installs`;
  return `${count.toLocaleString()} ${count === 1 ? "install" : "installs"}`;
}

function statusBadge(status: DiscoveredSkill["status"]) {
  if (status === "ready") return <span className="badge good">Ready</span>;
  if (status === "imported") return <span className="badge">In library</span>;
  if (status === "name-conflict") return <span className="badge warning">Name conflict</span>;
  return <span className="badge warning">Invalid</span>;
}

function Modal({ title, busy, error, close, children }: {
  title: string;
  busy: boolean;
  error: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={event => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <h2>{title}</h2>
      {error && <p className="notice error" role="alert">{error}</p>}
      {children}
    </dialog>
  );
}

export function DiscoverPage({
  api,
  existingSkillCount,
  onImported,
  onOpenSkill,
}: DiscoverPageProps) {
  const [tab, setTab] = useState<DiscoverTab>("local");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ text: string; skillId?: string } | null>(null);

  const [scan, setScan] = useState<DiscoveryScan | null>(null);
  const [scanMode, setScanMode] = useState<"known" | "custom">("known");
  const [scanning, setScanning] = useState(false);
  const [localQuery, setLocalQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [bulkSummary, setBulkSummary] = useState<BulkImportResult | null>(null);
  const [previewingSource, setPreviewingSource] = useState<string | null>(null);

  const [marketQuery, setMarketQuery] = useState("");
  const [marketResults, setMarketResults] = useState<MarketplaceSkill[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketSearched, setMarketSearched] = useState(false);
  const [marketAction, setMarketAction] = useState<{ id: string; kind: "preview" | "install" } | null>(null);
  const [installedIds, setInstalledIds] = useState<Record<string, string>>({});
  const [copiedUrlId, setCopiedUrlId] = useState<string | null>(null);
  const marketInitialized = useRef(false);
  const copyTimer = useRef<number | null>(null);

  const [overlay, setOverlay] = useState<PreviewOverlay | null>(null);
  const [modalError, setModalError] = useState("");

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
  }, []);

  useEffect(() => {
    let current = true;
    setScanning(true);
    setError("");
    void api.scanKnownSkills()
      .then(result => {
        if (!current) return;
        setScan(result);
        setScanMode("known");
        setSelected([]);
      })
      .catch(value => {
        if (current) setError(explain(value));
      })
      .finally(() => {
        if (current) setScanning(false);
      });
    return () => { current = false; };
  }, [api]);

  useEffect(() => {
    if (tab !== "marketplace" || marketInitialized.current) return;
    marketInitialized.current = true;
    void runMarketplaceSearch("agent");
  }, [tab]);

  async function scanKnown(announce = false) {
    setScanning(true);
    setError("");
    setBulkSummary(null);
    if (announce) setNotice(null);
    try {
      const result = await api.scanKnownSkills();
      setScan(result);
      setScanMode("known");
      setSelected([]);
      if (announce) {
        setNotice({
          text: `Scanned ${result.roots.length} known ${result.roots.length === 1 ? "folder" : "folders"} (${result.skills.length} ${result.skills.length === 1 ? "skill" : "skills"} found).`,
        });
      }
    } catch (value) {
      setError(explain(value));
    } finally {
      setScanning(false);
    }
  }

  async function scanCustomFolder() {
    setScanning(true);
    setError("");
    setBulkSummary(null);
    try {
      const result = await api.scanFolderForSkills();
      if (!result) return;
      setScan(result);
      setScanMode("custom");
      setSelected([]);
      setNotice({
        text: `Found ${result.skills.length} ${result.skills.length === 1 ? "skill" : "skills"} in selected folder.`,
      });
    } catch (value) {
      setError(explain(value));
    } finally {
      setScanning(false);
    }
  }

  async function refreshAfterLocalImport(importedSources: Set<string>) {
    if (scanMode === "known") {
      try {
        const refreshed = await api.scanKnownSkills();
        setScan(refreshed);
      } catch (value) {
        setError(explain(value));
      }
    } else {
      setScan(previous => previous ? {
        ...previous,
        skills: previous.skills.map(item => importedSources.has(item.source)
          ? { ...item, status: "imported", detail: "Already in your Spellbook library." }
          : item),
      } : previous);
    }
  }

  async function importLocalFolders(folders: string[], closeOverlay = false) {
    if (!folders.length) return;
    setImporting(true);
    setError("");
    setModalError("");
    setNotice(null);
    try {
      const result = await api.bulkImportSkills(folders);
      setBulkSummary(result);
      const importedSources = new Set(result.imported.map(item => item.source));
      setSelected(previous => previous.filter(source => !importedSources.has(source)));
      if (result.imported.length) {
        await onImported(result.imported.length, result.imported[0]?.id);
      }
      await refreshAfterLocalImport(importedSources);
      if (closeOverlay) {
        if (result.failed.length && !result.imported.length) {
          setModalError(result.failed[0]?.reason || "Could not import skill.");
        } else {
          setOverlay(null);
        }
      }
    } catch (value) {
      const msg = explain(value);
      if (closeOverlay) setModalError(msg);
      else setError(msg);
    } finally {
      setImporting(false);
    }
  }

  async function openLocalPreview(item: DiscoveredSkill) {
    setPreviewingSource(item.source);
    setError("");
    setModalError("");
    try {
      const markdown = await api.previewDiscoveredSkill(item.source);
      setOverlay({ kind: "local", skill: item, markdown });
    } catch (value) {
      setError(explain(value));
    } finally {
      setPreviewingSource(null);
    }
  }

  async function runMarketplaceSearch(rawQuery: string) {
    const trimmed = rawQuery.trim();
    if (!trimmed) return;
    setMarketLoading(true);
    setMarketSearched(true);
    setError("");
    try {
      setMarketResults(await api.searchMarketplace(trimmed));
    } catch (value) {
      setError(explain(value));
    } finally {
      setMarketLoading(false);
    }
  }

  function handleMarketplaceSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runMarketplaceSearch(marketQuery || "agent");
  }

  async function openMarketplacePreview(skill: MarketplaceSkill) {
    setMarketAction({ id: skill.id, kind: "preview" });
    setError("");
    setModalError("");
    try {
      const preview = await api.previewMarketplaceSkill(skill);
      setOverlay({ kind: "marketplace", preview });
    } catch (value) {
      setError(explain(value));
    } finally {
      setMarketAction(null);
    }
  }

  async function installMarketplace(skill: MarketplaceSkill, fromModal = false) {
    setMarketAction({ id: skill.id, kind: "install" });
    setError("");
    setModalError("");
    try {
      const installed = await api.installMarketplaceSkill(skill);
      setInstalledIds(previous => ({ ...previous, [skill.id]: installed.id }));
      await onImported(1, installed.id);
      setNotice({
        text: `Installed ${installed.name} to your library (not yet deployed to Codex).`,
        skillId: installed.id,
      });
      if (fromModal) {
        setOverlay(previous => previous?.kind === "marketplace"
          ? { ...previous, preview: { ...previous.preview, alreadyInLibrary: true } }
          : previous);
      }
    } catch (value) {
      const msg = explain(value);
      if (fromModal) setModalError(msg);
      else setError(msg);
    } finally {
      setMarketAction(null);
    }
  }

  async function copyExternalUrl(skill: MarketplaceSkill) {
    try {
      await navigator.clipboard.writeText(skill.url);
      setCopiedUrlId(skill.id);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => {
        setCopiedUrlId(current => (current === skill.id ? null : current));
        copyTimer.current = null;
      }, 2000);
      setNotice({ text: `Copied ${skill.url} to clipboard.` });
    } catch (value) {
      setError(explain(value));
    }
  }

  const allDiscovered = scan?.skills ?? [];
  const allReady = allDiscovered.filter(item => item.status === "ready");
  const needle = localQuery.trim().toLowerCase();
  const filteredLocal = allDiscovered.filter(item => {
    const matchesStatus = statusFilter === "all"
      || (statusFilter === "ready" && item.status === "ready")
      || (statusFilter === "imported" && item.status === "imported")
      || (statusFilter === "issues" && (item.status === "name-conflict" || item.status === "invalid"));
    if (!matchesStatus) return false;
    if (!needle) return true;
    return [item.name, item.description, item.rootLabel, item.source]
      .some(value => value.toLowerCase().includes(needle));
  });
  const selectableReady = filteredLocal.filter(item => item.status === "ready");
  const selectedSet = new Set(selected);
  const localBusy = scanning || importing;

  function toggleSelected(source: string) {
    setSelected(previous => previous.includes(source)
      ? previous.filter(item => item !== source)
      : [...previous, source]);
  }

  const closeOverlay = () => {
    setOverlay(null);
    setModalError("");
  };

  return (
    <>
      <header>
        <div>
          <h1>Discover &amp; Import</h1>
          <p>
            Find skills across Codex folders, your PC, or the skills.sh marketplace. Imports stay in your library until you deploy them.
            {" "}({existingSkillCount} in library)
          </p>
        </div>
      </header>

      <div className="filters" role="tablist" aria-label="Discovery source">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "local"}
          className={tab === "local" ? "primary" : undefined}
          onClick={() => setTab("local")}
        >
          Local folders
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "marketplace"}
          className={tab === "marketplace" ? "primary" : undefined}
          onClick={() => setTab("marketplace")}
        >
          Marketplace (skills.sh &amp; GitHub)
        </button>
      </div>

      {!overlay && error && <p className="notice error" role="alert">{error}</p>}
      {notice && (
        <div className="notice row-actions" role="status" style={{ justifyContent: "space-between" }}>
          <span>{notice.text}</span>
          {notice.skillId && (
            <button
              type="button"
              className="text-button"
              onClick={() => onOpenSkill(notice.skillId!)}
            >
              Open in library
            </button>
          )}
        </div>
      )}

      {tab === "local" && (
        <>
          <div className="filters">
            <button type="button" disabled={localBusy} onClick={() => void scanKnown(true)}>
              Scan known Codex folders
            </button>
            <button type="button" disabled={localBusy} onClick={() => void scanCustomFolder()}>
              Scan any folder on PC…
            </button>
          </div>

          {scanning && <p className="quiet progress" role="status">Scanning folders for skills…</p>}

          {scan && !!scan.roots.length && (
            <div className="filters" aria-label="Scanned roots">
              {scan.roots.map(root => (
                <span
                  key={`${root.label}:${root.path}`}
                  className={root.exists && root.count > 0 ? "badge good" : "badge"}
                  title={root.exists ? root.path : `${root.path} (not found)`}
                >
                  {root.label} · {root.count}
                </span>
              ))}
            </div>
          )}

          {bulkSummary && (
            <div className={bulkSummary.failed.length ? "notice error" : "notice"} role="status">
              <div className="row-actions" style={{ justifyContent: "space-between" }}>
                <strong>
                  Imported {bulkSummary.imported.length} {bulkSummary.imported.length === 1 ? "skill" : "skills"}
                  {bulkSummary.failed.length ? ` · ${bulkSummary.failed.length} failed` : "."}
                </strong>
                {bulkSummary.imported[0] && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => onOpenSkill(bulkSummary.imported[0].id)}
                  >
                    Open {bulkSummary.imported[0].name}
                  </button>
                )}
              </div>
              {!!bulkSummary.failed.length && (
                <ul className="files">
                  {bulkSummary.failed.map(item => (
                    <li key={item.source}>
                      <strong>{item.name}</strong>: {item.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="filters">
            <input
              type="search"
              aria-label="Filter discovered skills"
              placeholder="Filter by name, description, or folder"
              value={localQuery}
              onChange={event => setLocalQuery(event.target.value)}
            />
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={event => setStatusFilter(event.target.value as StatusFilter)}
            >
              <option value="all">All</option>
              <option value="ready">Ready to import</option>
              <option value="imported">Already in library</option>
              <option value="issues">Conflicts / Invalid</option>
            </select>
          </div>

          {allReady.length > 0 && (
            <div className="filters">
              <button
                type="button"
                disabled={localBusy || !selectableReady.length}
                onClick={() => setSelected(selectableReady.map(item => item.source))}
              >
                Select all ready ({selectableReady.length})
              </button>
              <button
                type="button"
                disabled={localBusy || !selected.length}
                onClick={() => setSelected([])}
              >
                Clear selection
              </button>
              <button
                type="button"
                className="primary"
                disabled={localBusy || !selected.length}
                onClick={() => void importLocalFolders([...selected])}
              >
                {importing ? "Importing…" : `Import selected (${selected.length})`}
              </button>
            </div>
          )}

          {!scanning && !filteredLocal.length && (
            <p className="card panel quiet">
              {allDiscovered.length
                ? "No discovered skills match these filters."
                : "No skills found in the scanned folders. Try scanning another folder on your PC."}
            </p>
          )}

          {!!filteredLocal.length && (
            <section className="card panel">
              <h2>Discovered skills <span className="quiet">· {filteredLocal.length}</span></h2>
              <ul className="files">
                {filteredLocal.map(item => {
                  const isReady = item.status === "ready";
                  const isChecked = selectedSet.has(item.source);
                  const isPreviewing = previewingSource === item.source;
                  return (
                    <li className="loadout-row" key={item.source}>
                      <div style={{ flex: "1 1 280px", minWidth: 0 }}>
                        <div className="row-actions">
                          <input
                            type="checkbox"
                            aria-label={`Select ${item.name}`}
                            checked={isChecked}
                            disabled={!isReady || localBusy}
                            onChange={() => toggleSelected(item.source)}
                            style={{ width: "1rem", height: "1rem", minHeight: "auto", padding: 0, flex: "0 0 auto" }}
                          />
                          <div>
                            <span className="eyeline">{item.rootLabel}</span>
                            <div><strong>{item.name}</strong></div>
                          </div>
                          {statusBadge(item.status)}
                          <span className="badge">
                            {item.fileCount} {item.fileCount === 1 ? "file" : "files"}
                          </span>
                        </div>
                        {item.description && <p className="quiet">{item.description}</p>}
                        {!isReady && item.detail && <p className="quiet">{item.detail}</p>}
                        <code className="path quiet">{item.source}</code>
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          disabled={localBusy || isPreviewing}
                          onClick={() => void openLocalPreview(item)}
                        >
                          {isPreviewing ? "Loading…" : "Preview"}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}

      {tab === "marketplace" && (
        <>
          <form className="filters" onSubmit={handleMarketplaceSubmit}>
            <input
              type="search"
              aria-label="Search marketplace"
              placeholder="Search skills.sh (e.g. react, testing, design) or enter GitHub owner/repo"
              value={marketQuery}
              onChange={event => setMarketQuery(event.target.value)}
            />
            <button type="submit" className="primary" disabled={marketLoading}>
              {marketLoading ? "Searching…" : "Search"}
            </button>
          </form>

          <div className="filters" aria-label="Quick search topics">
            {quickTopics.map(topic => (
              <button
                key={topic}
                type="button"
                disabled={marketLoading}
                onClick={() => {
                  setMarketQuery(topic);
                  void runMarketplaceSearch(topic);
                }}
              >
                {topic}
              </button>
            ))}
          </div>

          {marketLoading && <p className="quiet progress" role="status">Searching skills.sh…</p>}

          {!marketLoading && marketSearched && !marketResults.length && (
            <p className="card panel quiet">No marketplace skills matched that search.</p>
          )}

          <div className="card-grid">
            {marketResults.map(item => {
              const acting = marketAction?.id === item.id;
              const previewing = acting && marketAction?.kind === "preview";
              const installing = acting && marketAction?.kind === "install";
              const installedSkillId = installedIds[item.id];
              return (
                <article className="card panel skill-card" key={item.id}>
                  <span className="eyeline">{item.source}</span>
                  <div className="row-actions" style={{ justifyContent: "space-between", marginTop: ".2rem" }}>
                    <strong>{item.name}</strong>
                    {item.installs != null && (
                      <span className="badge">{formatInstalls(item.installs)}</span>
                    )}
                  </div>
                  {item.description && <p className="quiet lower">{item.description}</p>}

                  {item.githubRepo ? (
                    <div className="actions" style={{ marginTop: "auto", paddingTop: ".9rem" }}>
                      <button
                        type="button"
                        disabled={acting}
                        onClick={() => void openMarketplacePreview(item)}
                      >
                        {previewing ? "Loading…" : "Preview"}
                      </button>
                      {installedSkillId ? (
                        <button
                          type="button"
                          onClick={() => onOpenSkill(installedSkillId)}
                        >
                          Open in library
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="primary"
                          disabled={acting}
                          onClick={() => void installMarketplace(item)}
                        >
                          {installing ? "Installing…" : "Install to library"}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div style={{ marginTop: "auto", paddingTop: ".9rem" }}>
                      <p className="quiet">External host · View at skills.sh</p>
                      <code className="path quiet">{item.url}</code>
                      <div className="actions">
                        <button type="button" onClick={() => void copyExternalUrl(item)}>
                          {copiedUrlId === item.id ? "Copied" : "Copy URL"}
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </>
      )}

      {overlay?.kind === "local" && (
        <Modal title={overlay.skill.name} busy={importing} error={modalError} close={closeOverlay}>
          <p className="quiet">{overlay.skill.rootLabel}</p>
          <code className="path quiet">{overlay.skill.source}</code>
          <pre>{overlay.markdown}</pre>
          <div className="actions">
            {overlay.skill.status === "ready" && (
              <button
                type="button"
                className="primary"
                disabled={importing}
                onClick={() => void importLocalFolders([overlay.skill.source], true)}
              >
                {importing ? "Importing…" : "Import this skill"}
              </button>
            )}
            <button type="button" disabled={importing} onClick={closeOverlay}>Close</button>
          </div>
        </Modal>
      )}

      {overlay?.kind === "marketplace" && (
        <Modal
          title={overlay.preview.skill.name}
          busy={marketAction?.kind === "install"}
          error={modalError}
          close={closeOverlay}
        >
          <p className="quiet">
            {overlay.preview.skill.source}
            {overlay.preview.branch ? ` · ${overlay.preview.branch}` : ""}
          </p>
          {overlay.preview.repoPath && <code className="path quiet">{overlay.preview.repoPath}</code>}
          <pre>{overlay.preview.markdown}</pre>
          <details>
            <summary>{overlay.preview.files.length} {overlay.preview.files.length === 1 ? "file" : "files"}</summary>
            <ul className="files">
              {overlay.preview.files.map(file => <li key={file}>{file}</li>)}
            </ul>
          </details>
          <div className="actions">
            {overlay.preview.alreadyInLibrary || installedIds[overlay.preview.skill.id] ? (
              <span className="badge">Already in library</span>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={marketAction?.kind === "install"}
                onClick={() => void installMarketplace(overlay.preview.skill, true)}
              >
                {marketAction?.kind === "install" ? "Installing…" : "Install to library"}
              </button>
            )}
            <button
              type="button"
              disabled={marketAction?.kind === "install"}
              onClick={closeOverlay}
            >
              Close
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
