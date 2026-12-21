import React, { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { globalScope, skillCategories } from "../shared/contracts.js";
import type {
  BundledSkill, Deployment, InstalledPlugin, LoadoutReview, PluginBundle, PluginInventory,
  PluginTools, Review, Skill, SkillDocuments, SkillMetadata, SpellbookApi, View,
} from "../shared/contracts.js";
import { CodexHandoffBar } from "./pages/CodexHandoffBar.js";
import { DiscoverPage } from "./pages/DiscoverPage.js";
import { McpPage } from "./pages/McpPage.js";
import "./style.css";

declare global { interface Window { spellbook: SpellbookApi } }
const api = window.spellbook;
const empty: View = { skills: [], projects: [], deployments: [], loadouts: [], projectPlugins: [] };
const explain = (value: unknown) => String(value instanceof Error ? value.message : value)
  .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/u, "");

type Page =
  | { type: "library" | "discover" | "projects" | "plugins" | "loadouts" | "mcp" }
  | { type: "skill" | "project" | "plugin" | "loadout"; id: string };
type LoadoutTarget = { type: "skill"; skill: Skill } | { type: "plugin"; plugin: InstalledPlugin };
type Overlay =
  | { kind: "deploy"; review: Review }
  | { kind: "deploy-loadout"; review: LoadoutReview; enablePlugins: boolean }
  | { kind: "remove"; deployment: Deployment }
  | { kind: "uninstall"; skill: Skill }
  | { kind: "edit"; skill: Skill; text: string }
  | { kind: "bundled-skill"; name: string; subtitle: string; text: string }
  | { kind: "loadout"; target: LoadoutTarget };

function Badge({ deployment }: { deployment: Deployment }) {
  if (deployment.conflict) return <span className="badge warning">Files changed</span>;
  if (deployment.observation.status === "verified") return <span className="badge good">✓ Deployed</span>;
  if (deployment.observation.status === "disabled") return <span className="badge warning">Disabled in Codex</span>;
  return <span className="badge warning">Copied · Codex unverified</span>;
}

function Modal({ title, busy, error, close, children }: {
  title: string; busy: boolean; error: string; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-label={title} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2>{title}</h2>
    {error && <p className="notice error" role="alert">{error}</p>}
    {children}
  </dialog>;
}

function MetadataForm({ skill, busy, save }: { skill: Skill; busy: boolean; save: (data: SkillMetadata) => void }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    save({
      category: String(form.get("category")),
      tags: String(form.get("tags")).split(",").map(tag => tag.trim()).filter(Boolean),
      rating: Number(form.get("rating")),
      sourceUrl: String(form.get("sourceUrl")),
    });
  }
  return <form onSubmit={submit}>
    <div className="form-grid">
      <label>Category<select name="category" aria-label="Category" defaultValue={skill.category}>
        <option value="">Uncategorized</option>
        {skill.category && !skillCategories.some(category => category === skill.category) && <option value={skill.category}>{skill.category}</option>}
        {skillCategories.map(category => <option key={category}>{category}</option>)}
      </select></label>
      <label>Rating<select name="rating" aria-label="Rating" defaultValue={skill.rating}>
        <option value={0}>Unrated</option>
        {[1, 2, 3, 4, 5].map(rating => <option value={rating} key={rating}>{"★".repeat(rating)} {rating} / 5</option>)}
      </select></label>
      <label>Tags, separated by commas<input name="tags" defaultValue={skill.tags.join(", ")} maxLength={980} /></label>
      <label>Source URL<input name="sourceUrl" type="url" defaultValue={skill.sourceUrl} placeholder="https://…" maxLength={2000} /></label>
    </div>
    <div className="actions"><button disabled={busy}>Save details</button></div>
  </form>;
}

function PluginContents({ plugin, busy, openSkill }: { plugin: InstalledPlugin; busy: boolean; openSkill: (skill: BundledSkill) => void }) {
  const { id, version } = plugin;
  const [bundle, setBundle] = useState<PluginBundle | null>(null);
  const [error, setError] = useState("");
  const [tools, setTools] = useState<PluginTools | null>(null);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState("");
  useEffect(() => {
    let current = true;
    void api.inspectPlugin(id, version).then(value => { if (current) setBundle(value); })
      .catch(value => { if (current) setError(explain(value)); });
    return () => { current = false; };
  }, [id, version]);

  async function loadTools() {
    setToolsLoading(true);
    setToolsError("");
    try { setTools(await api.readPluginTools(id, version)); }
    catch (value) { setToolsError(explain(value)); }
    finally { setToolsLoading(false); }
  }

  if (error) return <p className="notice error" role="alert">{error}</p>;
  if (!bundle) return <p className="quiet" role="status">Reading the installed plugin package…</p>;
  if (bundle.status === "unavailable") return <p className="card panel quiet">The installed package is unavailable locally. Bundled skills and tools can’t be inspected here.</p>;
  return <>
    <section className="card panel">
      <h2>Bundled skills <span className="quiet">· {bundle.skills.length}</span></h2>
      {!bundle.skills.length && <p className="quiet">This package declares no bundled skills.</p>}
      <ul className="files">{bundle.skills.map(skill => <li className="loadout-row" key={skill.path}>
        <div><button className="text-button" disabled={busy} onClick={() => openSkill(skill)}>{skill.name}</button>
          {skill.description && <p className="quiet">{skill.description}</p>}</div>
      </li>)}</ul>
    </section>
    <section className="card panel">
      <h2>Tools and connectors</h2>
      {!bundle.servers.length && !bundle.connectors.length && <p className="quiet">This package declares no connectors or MCP servers.</p>}
      {!!bundle.servers.length && <>
        <ul className="files">{bundle.servers.map(server => <li className="loadout-row" key={server}><strong>{server}</strong><span className="badge">MCP server</span></li>)}</ul>
        <p className="quiet">Individual MCP tool names are available only after connecting to the server in Codex.</p>
      </>}
      {!!bundle.connectors.length && <>
        <ul className="files">{bundle.connectors.map(connector => <li className="loadout-row" key={connector.name}><strong>{connector.name}</strong><span className="badge">Connector</span></li>)}</ul>
        {bundle.connectors.some(connector => connector.id) && !tools && <button disabled={toolsLoading} onClick={() => void loadTools()}>
          {toolsLoading ? "Reading tool catalogue…" : "Show connector tools"}
        </button>}
      </>}
      {toolsError && <p className="notice error" role="alert">{toolsError}</p>}
      {tools?.map(connector => <details open key={connector.name}>
        <summary>{connector.name}{connector.tools && ` · ${connector.tools.length} tools`}</summary>
        {connector.tools === null ? <p className="quiet">Codex did not supply a tool catalogue for this connector.</p>
          : <ul className="files">{connector.tools.map(tool => <li className="loadout-row" key={tool.name}>
            <div><strong>{tool.title}</strong> {tool.title !== tool.name && <code className="quiet">{tool.name}</code>}
              {tool.description && <p className="quiet">{tool.description}</p>}</div>
          </li>)}</ul>}
      </details>)}
    </section>
  </>;
}

function App() {
  const [view, setView] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState<Page>({ type: "library" });
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [projectChoice, setProjectChoice] = useState("");
  const [skillChoice, setSkillChoice] = useState("");
  const [loadoutChoice, setLoadoutChoice] = useState("");
  const [projectLoadoutChoice, setProjectLoadoutChoice] = useState("");
  const [pluginChoice, setPluginChoice] = useState("");
  const [pluginInventory, setPluginInventory] = useState<PluginInventory | null>(null);
  const [pluginLoading, setPluginLoading] = useState(false);
  const [pluginError, setPluginError] = useState("");
  const [togglingPlugin, setTogglingPlugin] = useState<string | null>(null);
  const [documents, setDocuments] = useState<{ id: string; data: SkillDocuments } | null>(null);
  const [inspected, setInspected] = useState<Record<string, Deployment>>({});
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const plugins = pluginInventory?.plugins;
  const selectedPlugin = page.type === "plugin" ? plugins?.find(item => item.id === page.id) : undefined;
  const pluginCoverageNote = pluginInventory?.coverage === "local-only"
    ? "Codex returned local installations only. Marketplace plugins may be missing from this list."
    : pluginInventory?.coverage === "partial" ? "One or more marketplaces could not be read. This list may be incomplete." : "";
  const active = view.deployments.map(deployment => inspected[deployment.id] ?? deployment);
  const skill = page.type === "skill" ? view.skills.find(item => item.id === page.id) : undefined;
  const project = page.type === "project" ? view.projects.find(item => item.id === page.id) : undefined;
  const loadout = page.type === "loadout" ? view.loadouts.find(item => item.id === page.id) : undefined;
  const document = documents?.id === skill?.id ? documents?.data : undefined;
  const availableCategories = [...new Set(view.skills.map(item => item.category).filter(Boolean))].sort();

  useEffect(() => {
    void api.view().then(setView).catch(value => setError(explain(value))).finally(() => setLoading(false));
  }, []);

  function navigate(next: Page) {
    setPage(next);
    setProjectChoice("");
    setSkillChoice("");
    setPluginChoice("");
    setProjectLoadoutChoice("");
    setError("");
    setMessage("");
    if ((next.type === "plugins" || next.type === "plugin" || next.type === "loadout" || next.type === "project") && !plugins && !pluginLoading) {
      void refreshPlugins();
    }
  }

  async function refreshPlugins() {
    setPluginLoading(true);
    setPluginError("");
    try {
      setPluginInventory(await api.listPlugins());
    } catch (value) {
      setPluginInventory(null);
      setPluginError(explain(value));
    } finally {
      setPluginLoading(false);
    }
  }

  async function run(action: () => Promise<void>, refresh = true) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
      if (refresh) setView(await api.view());
    } catch (value) {
      setError(explain(value));
    } finally {
      setBusy(false);
    }
  }

  async function togglePlugin(plugin: InstalledPlugin) {
    setTogglingPlugin(plugin.id);
    setError("");
    setMessage("");
    try {
      const result = await api.setPluginEnabled(plugin.id, !plugin.enabled);
      setMessage(result.detail);
      setPluginInventory(previous => previous
        ? { ...previous, plugins: previous.plugins.map(item => item.id === plugin.id ? { ...item, enabled: result.enabled } : item) }
        : previous);
      void refreshPlugins();
    } catch (value) {
      setError(explain(value));
    } finally {
      setTogglingPlugin(null);
    }
  }

  const importSkill = () => void run(async () => {
    const imported = await api.importSkill();
    if (imported) navigate({ type: "skill", id: imported.id });
  });
  const addProject = () => void run(async () => {
    const added = await api.addProject();
    if (added) navigate({ type: "project", id: added.id });
  });
  const prepareDemo = () => void run(async () => {
    const demo = await api.prepareDemo();
    navigate({ type: "skill", id: demo.skill.id });
    setProjectChoice(demo.project.id);
    setMessage("Demo skill and project ready.");
  });
  const preview = (skillId: string, projectId: string) => void run(async () => {
    setOverlay({ kind: "deploy", review: await api.preview(skillId, projectId) });
  }, false);
  const apply = (review: Review) => void run(async () => {
    const deployed = await api.apply(review.token).finally(() => setOverlay(null));
    setMessage(deployed.observation.status === "verified" && !review.replaces.length
      ? `Deployed to ${review.projectName}.` : deployed.observation.detail);
  });
  const previewLoadout = (loadoutId: string, projectId: string) => void run(async () => {
    const review = await api.previewLoadout(loadoutId, projectId);
    setOverlay({ kind: "deploy-loadout", review, enablePlugins: true });
  }, false);
  const applyLoadout = (review: LoadoutReview, enablePlugins: boolean) => void run(async () => {
    const result = await api.applyLoadout(review.token, enablePlugins).finally(() => setOverlay(null));
    const parts: string[] = [];
    if (result.deployed.length) parts.push(`Deployed ${result.deployed.length} ${result.deployed.length === 1 ? "skill" : "skills"}`);
    if (result.pluginsAssigned.length) parts.push(`assigned ${result.pluginsAssigned.length} ${result.pluginsAssigned.length === 1 ? "plugin" : "plugins"}`);
    if (result.pluginsEnabled.length) parts.push(`enabled ${result.pluginsEnabled.length} in Codex`);
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped`);
    if (result.pluginsFailed.length) parts.push(`${result.pluginsFailed.length} plugin enable failed`);
    setMessage(parts.length ? `${parts.join(", ")}.` : `Loadout "${review.loadoutName}" is already up to date on ${review.projectName}.`);
    if (result.pluginsEnabled.length) void refreshPlugins();
  });
  const remove = (deployment: Deployment) => void run(async () => {
    try {
      await api.remove(deployment.id);
    } catch (value) {
      const checked = await api.inspect(deployment.id).catch(() => null);
      if (checked) setInspected(previous => ({ ...previous, [checked.id]: checked }));
      throw value;
    }
    setOverlay(null);
    setMessage("Deployment removed.");
  });
  const inspect = (deployment: Deployment) => void run(async () => {
    const checked = await api.inspect(deployment.id);
    setInspected(previous => ({ ...previous, [checked.id]: checked }));
    setMessage(checked.conflict ? "Spellbook found a missing or changed copy. Files were left in place." : "Deployment files match Spellbook’s saved copy.");
  }, false);
  const loadDocuments = (skillId: string) => void run(async () => {
    setDocuments({ id: skillId, data: await api.documents(skillId) });
  }, false);
  const edit = (item: Skill) => void run(async () => {
    const data = await api.documents(item.id);
    setDocuments({ id: item.id, data });
    setOverlay({ kind: "edit", skill: item, text: data.skill });
  }, false);

  function globalToggle(item: Skill) {
    const deployment = active.find(entry => entry.skillId === item.id && entry.projectId === globalScope);
    return <button className="scope-toggle" type="button" role="switch" aria-checked={!!deployment}
      aria-label={`Global deployment for ${item.name}`} disabled={busy}
      onClick={() => deployment ? setOverlay({ kind: "remove", deployment }) : preview(item.id, globalScope)}>
      <span className="switch-track" aria-hidden="true" />
      {deployment ? "Global" : "Global off"}
    </button>;
  }

  function pluginToggle(plugin: InstalledPlugin) {
    const working = togglingPlugin === plugin.id;
    return <button className="scope-toggle" type="button" role="switch" aria-checked={plugin.enabled}
      aria-label={`Enable ${plugin.name} in Codex`} disabled={busy || working}
      onClick={() => void togglePlugin(plugin)}>
      <span className="switch-track" aria-hidden="true" />
      {working ? "Updating…" : plugin.enabled ? "Enabled in Codex" : "Disabled in Codex"}
    </button>;
  }

  function deploymentRow(deployment: Deployment, label: string, link?: Page) {
    return <article className="deployment-row" key={deployment.id}>
      <div>
        {link ? <button className="text-button" onClick={() => navigate(link)}>{label}</button> : <strong>{label}</strong>}
        <code className="path quiet">{deployment.destination}</code>
      </div>
      <div className="row-actions">
        <Badge deployment={deployment} />
        <button disabled={busy} onClick={() => inspect(deployment)}>Check files</button>
        <button disabled={busy} onClick={() => remove(deployment)}>Remove</button>
      </div>
    </article>;
  }

  const search = query.trim().toLowerCase();
  const visible = view.skills.filter(item => (!category || item.category === category) &&
    (!search || [item.name, item.description, item.category, item.source, item.sourceUrl, ...item.tags].some(value => value.toLowerCase().includes(search))));
  const skillDeployments = skill ? active.filter(item => item.skillId === skill.id) : [];
  const skillLoadouts = skill ? view.loadouts.filter(item => item.skillIds.includes(skill.id)) : [];
  const pluginLoadouts = selectedPlugin ? view.loadouts.filter(item => item.plugins.some(plugin => plugin.id === selectedPlugin.id)) : [];
  const pluginProjects = selectedPlugin
    ? view.projects.filter(item => view.projectPlugins.some(entry => entry.projectId === item.id && entry.pluginId === selectedPlugin.id))
    : [];
  const projectDeployments = project ? active.filter(item => item.projectId === project.id || item.projectId === globalScope) : [];
  const projectAssignedPlugins = project ? view.projectPlugins.filter(item => item.projectId === project.id) : [];
  const eligible = view.skills.filter(item => !projectDeployments.some(deployment => deployment.skillId === item.id));
  const displayError = !overlay && error;
  const close = () => { setOverlay(null); setError(""); };
  const loadoutTarget = overlay?.kind === "loadout" ? overlay.target : undefined;
  const loadoutOptions = loadoutTarget ? view.loadouts.filter(item => loadoutTarget.type === "skill"
    ? !item.skillIds.includes(loadoutTarget.skill.id)
    : !item.plugins.some(plugin => plugin.id === loadoutTarget.plugin.id)) : [];
  const openLoadout = (target: LoadoutTarget) => {
    setLoadoutChoice("");
    setError("");
    setOverlay({ kind: "loadout", target });
  };

  const projectHandoffPrompt = project ? (() => {
    const skillNames = projectDeployments
      .map(entry => view.skills.find(item => item.id === entry.skillId)?.name)
      .filter((name): name is string => Boolean(name));
    const pluginNames = projectAssignedPlugins.map(item => item.name);
    const parts: string[] = [];
    if (skillNames.length) parts.push("Use " + skillNames.map(name => "$" + name).join(", "));
    if (pluginNames.length) parts.push("with plugins " + pluginNames.join(", "));
    return parts.length ? parts.join(" ") + " to help with [describe your task]." : undefined;
  })() : undefined;

  const firstSkillProject = skill
    ? view.projects.find(item => skillDeployments.some(dep => dep.projectId === item.id))
    : undefined;

  return <div className="app">
    <aside className="rail" aria-label="Spellbook">
      <div className="brand"><span className="brand-mark" aria-hidden="true">S</span> Spellbook</div>
      <nav aria-label="Workspace">
        <button aria-current={page.type === "library" || page.type === "skill" ? "page" : undefined}
          onClick={() => navigate({ type: "library" })}>Skill library</button>
        <button aria-current={page.type === "discover" ? "page" : undefined}
          onClick={() => navigate({ type: "discover" })}>Discover</button>
        <button aria-current={page.type === "projects" || page.type === "project" ? "page" : undefined}
          onClick={() => navigate({ type: "projects" })}>Projects</button>
        <button aria-current={page.type === "plugins" || page.type === "plugin" ? "page" : undefined}
          onClick={() => navigate({ type: "plugins" })}>Plugins</button>
        <button aria-current={page.type === "loadouts" || page.type === "loadout" ? "page" : undefined}
          onClick={() => navigate({ type: "loadouts" })}>Loadouts</button>
        <button aria-current={page.type === "mcp" ? "page" : undefined}
          onClick={() => navigate({ type: "mcp" })}>MCP servers</button>
      </nav>
    </aside>
    <main>
      {displayError && <p className="notice error" role="alert">{displayError}</p>}
      {message && <p className="notice" role="status">{message}</p>}
      {(loading || busy) && <p className="quiet progress" role="status">{loading ? "Opening Spellbook…" : "Working…"}</p>}

      {page.type === "library" && <>
        <header><div><h1>Skill library</h1><p>{view.skills.length} {view.skills.length === 1 ? "skill" : "skills"}</p></div>
          <div className="row-actions">
            <button disabled={busy || loading} onClick={prepareDemo}>Set up demo</button>
            <button disabled={busy || loading} onClick={() => navigate({ type: "discover" })}>Discover & bulk import</button>
            <button className="primary" disabled={busy || loading} onClick={importSkill}>Import skill folder</button>
          </div>
        </header>
        <div className="filters">
          <input type="search" aria-label="Search skills" placeholder="Search skills, tags, or sources" value={query} onChange={event => setQuery(event.target.value)} />
          <select aria-label="Filter by category" value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">All categories</option>{availableCategories.map(item => <option key={item}>{item}</option>)}
          </select>
        </div>
        {!visible.length && !loading && <p className="card panel quiet">{view.skills.length ? "No skills match these filters." : "Import a folder containing SKILL.md or try the demo."}</p>}
        <div className="card-grid">{visible.map(item => <article className="card skill-card" key={item.id}>
          <button className="card-open" onClick={() => navigate({ type: "skill", id: item.id })}>
            <span className="eyeline">{item.category || "Uncategorized"}</span>
            <strong>{item.name}</strong>
            <span className="card-description">{item.description}</span>
          </button>
          <div className="chips">{item.tags.map(tag => <span className="badge" key={tag}>{tag}</span>)}</div>
          <div className="skill-source quiet" title={item.sourceUrl || item.source}>
            {item.sourceUrl ? (/^https:\/\/github\.com\//iu.test(item.sourceUrl) ? "GitHub" : "Web source") + " · " + item.sourceUrl : "Local folder · " + item.source}
          </div>
          <div className="card-footer">
            <span className="rating" aria-label={item.rating ? `${item.rating} out of 5 stars` : "Unrated"}>{item.rating ? "★".repeat(item.rating) : "Unrated"}</span>
            {globalToggle(item)}
          </div>
        </article>)}</div>
      </>}

      {page.type === "discover" && <DiscoverPage
        api={api}
        existingSkillCount={view.skills.length}
        onImported={async (importedCount, firstSkillId) => {
          setView(await api.view());
          if (firstSkillId && importedCount === 1) navigate({ type: "skill", id: firstSkillId });
          setMessage(`Imported ${importedCount} ${importedCount === 1 ? "skill" : "skills"} to library.`);
        }}
        onOpenSkill={skillId => navigate({ type: "skill", id: skillId })}
      />}

      {skill && <>
        <button className="text-button back" onClick={() => navigate({ type: "library" })}>← Skill library</button>
        <header><div><h1>{skill.name}</h1><p>{skill.description}</p></div>{globalToggle(skill)}</header>
        <div className="detail-grid">
          <section className="card panel">
            <h2>Deployments</h2>
            {skillDeployments.length ? skillDeployments.map(entry => {
              const related = view.projects.find(item => item.id === entry.projectId);
              return deploymentRow(entry, entry.projectId === globalScope ? "All projects" : related?.name ?? "Project",
                related ? { type: "project", id: related.id } : undefined);
            }) : <p className="quiet">Library only</p>}
            {skillDeployments.some(entry => entry.observation.status === "verified") &&
              <CodexHandoffBar
                api={api}
                title="Use in Codex"
                projectRoot={firstSkillProject?.root}
                projectName={firstSkillProject?.name}
                prompt={"Use $" + skill.name + " to help with [describe your task]."}
                disabled={busy}
                onStatus={setMessage}
                onError={setError}
              />}
            {skillDeployments.some(entry => entry.projectId === globalScope)
              ? <p className="quiet">Global deployment applies to every project.</p>
              : <div className="row-actions lower">
                <select aria-label="Deployment project" value={projectChoice} onChange={event => setProjectChoice(event.target.value)} disabled={busy}>
                  <option value="">Choose a project</option>
                  {view.projects.filter(item => !skillDeployments.some(entry => entry.projectId === item.id))
                    .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <button className="primary" disabled={busy || !projectChoice || skillDeployments.some(entry => entry.projectId === projectChoice)}
                  onClick={() => preview(skill.id, projectChoice)}>Deploy to project</button>
                <button disabled={busy} onClick={addProject}>Add project</button>
              </div>}
          </section>
          <section className="card panel">
            <h2>Details</h2>
            <p className="quiet path">Imported from {skill.source}</p>
            <MetadataForm key={skill.id} skill={skill} busy={busy} save={data => void run(async () => {
              await api.saveMetadata(skill.id, data);
              setMessage("Skill details saved.");
            })} />
          </section>
          <section className="card panel">
            <h2>Documentation</h2>
            {document ? <>
              {document.readme && <details><summary>README</summary><pre>{document.readme}</pre></details>}
              <details open><summary>SKILL.md</summary><pre>{document.skill}</pre></details>
              {!!document.commands.length && <details><summary>Package commands</summary><ul className="files">
                {document.commands.map(command => <li key={command}><code>{command}</code></li>)}
              </ul><p className="quiet">Availability depends on the Codex client.</p></details>}
            </> : <p className="quiet">{skill.files.length} package files</p>}
            <div className="actions">
              {!document && <button disabled={busy} onClick={() => loadDocuments(skill.id)}>View documentation</button>}
              <button disabled={busy} onClick={() => edit(skill)}>Edit SKILL.md</button>
            </div>
          </section>
          <section className="card panel">
            <h2>Loadouts</h2>
            {skillLoadouts.length ? <ul className="files">{skillLoadouts.map(item => <li className="loadout-row" key={item.id}>
              <button className="text-button" onClick={() => navigate({ type: "loadout", id: item.id })}>{item.name}</button><button disabled={busy} aria-label={`Remove from ${item.name}`}
                onClick={() => void run(async () => api.removeFromLoadout(skill.id, item.id))}>Remove</button>
            </li>)}</ul> : <p className="quiet">No loadouts yet.</p>}
            <div className="actions"><button disabled={busy} onClick={() => openLoadout({ type: "skill", skill })}>Add to loadout</button></div>
          </section>
        </div>
        <footer className="skill-footer"><span className="quiet">Codex usage tracking is pending.</span>
          <button className="danger" disabled={busy} onClick={() => setOverlay({ kind: "uninstall", skill })}>Uninstall skill</button></footer>
      </>}

      {page.type === "projects" && <>
        <header><div><h1>Projects</h1><p>{view.projects.length} {view.projects.length === 1 ? "project" : "projects"}</p></div>
          <button className="primary" disabled={busy} onClick={addProject}>Add project</button>
        </header>
        <div className="card-grid">{view.projects.map(item => <article className="card" key={item.id}>
          <button className="card-open" onClick={() => navigate({ type: "project", id: item.id })}>
            <strong>{item.name}</strong><span className="quiet path">{item.root}</span>
            <span className="quiet">
              {active.filter(entry => entry.projectId === item.id || entry.projectId === globalScope).length} skills · {view.projectPlugins.filter(entry => entry.projectId === item.id).length} plugins
            </span>
          </button>
        </article>)}</div>
        {!view.projects.length && <p className="card panel quiet">Add a project folder to manage its skill deployments.</p>}
      </>}

      {project && <>
        <button className="text-button back" onClick={() => navigate({ type: "projects" })}>← Projects</button>
        <header>
          <div><h1>{project.name}</h1><p className="path">{project.root}</p></div>
        </header>
        <CodexHandoffBar
          api={api}
          title="Use in Codex"
          projectRoot={project.root}
          projectName={project.name}
          prompt={projectHandoffPrompt}
          disabled={busy}
          onStatus={setMessage}
          onError={setError}
        />
        <div className="detail-grid lower">
          <section className="card panel">
            <h2>Deployed skills</h2>
            {projectDeployments.length ? projectDeployments.map(entry => {
              const related = view.skills.find(item => item.id === entry.skillId);
              if (!related) return null;
              if (entry.projectId === globalScope) return <div className="deployment-row" key={entry.id}>
                <button className="text-button" onClick={() => navigate({ type: "skill", id: related.id })}>{related.name}</button>
                <span className="badge">Inherited globally</span>
              </div>;
              return deploymentRow(entry, related.name, { type: "skill", id: related.id });
            }) : <p className="quiet">No skills deployed through Spellbook.</p>}
            <div className="row-actions lower">
              <select aria-label="Skill to deploy" value={skillChoice} onChange={event => setSkillChoice(event.target.value)} disabled={busy}>
                <option value="">Choose a skill</option>{eligible.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <button className="primary" disabled={busy || !eligible.some(item => item.id === skillChoice)} onClick={() => preview(skillChoice, project.id)}>Deploy skill</button>
            </div>
            {!!view.loadouts.length && <div className="row-actions lower">
              <select aria-label="Loadout to apply" value={projectLoadoutChoice} onChange={event => setProjectLoadoutChoice(event.target.value)} disabled={busy}>
                <option value="">Apply a loadout…</option>
                {view.loadouts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <button disabled={busy || !projectLoadoutChoice} onClick={() => previewLoadout(projectLoadoutChoice, project.id)}>Deploy loadout</button>
            </div>}
          </section>
          <section className="card panel">
            <h2>Project plugins</h2>
            {!projectAssignedPlugins.length && <p className="quiet">No plugins assigned to this project yet.</p>}
            {projectAssignedPlugins.map(item => {
              const installed = plugins?.find(plugin => plugin.id === item.pluginId);
              return <div className="loadout-row" key={item.pluginId}>
                <div>
                  {installed
                    ? <button className="text-button" onClick={() => navigate({ type: "plugin", id: item.pluginId })}>{installed.name}</button>
                    : <strong>{item.name}</strong>}
                  <p className="quiet">{installed ? (installed.enabled ? "Enabled in Codex" : "Disabled in Codex") : "Status unavailable"}</p>
                </div>
                <div className="row-actions">
                  {installed && pluginToggle(installed)}
                  <button disabled={busy} onClick={() => void run(() => api.removePluginFromProject(project.id, item.pluginId))}>Remove</button>
                </div>
              </div>;
            })}
            <div className="row-actions lower">
              <select aria-label="Project plugin" value={pluginChoice} disabled={!plugins || pluginLoading} onChange={event => setPluginChoice(event.target.value)}>
                <option value="">Choose a plugin</option>
                {plugins?.filter(item => !projectAssignedPlugins.some(member => member.pluginId === item.id))
                  .map(item => <option key={item.id} value={item.id}>{item.name} · {item.marketplace}</option>)}
              </select>
              <button disabled={busy || !pluginChoice || !plugins} onClick={() => void run(async () => {
                const selected = plugins?.find(item => item.id === pluginChoice);
                if (selected) await api.assignPluginToProject(project.id, { id: selected.id, name: selected.name });
                setPluginChoice("");
              })}>Assign plugin</button>
              <button disabled={pluginLoading} onClick={() => void refreshPlugins()}>Refresh</button>
            </div>
          </section>
        </div>
      </>}

      {page.type === "plugins" && <>
        <header><div><h1>Plugins</h1><p>{plugins ? `${plugins.length} installed in Codex` : "Installed in Codex"}</p></div>
          <button disabled={pluginLoading} onClick={() => void refreshPlugins()}>Refresh plugins</button>
        </header>
        {pluginLoading && <p className="quiet" role="status">Reading installed plugins…</p>}
        {pluginError && <p className="notice error" role="alert">{pluginError}</p>}
        {pluginCoverageNote && <p className="notice" role="status">{pluginCoverageNote}</p>}
        {plugins?.length === 0 && pluginInventory?.coverage === "installed" && <p className="card panel quiet">Codex reported no installed plugins.</p>}
        <div className="card-grid">{plugins?.map(plugin => <article className="card skill-card" key={plugin.id}>
          <button className="card-open" onClick={() => navigate({ type: "plugin", id: plugin.id })}>
            <strong>{plugin.name}</strong>
            <span className="quiet">{plugin.marketplace}{plugin.version && " · " + plugin.version}</span>
            {plugin.description && <span className="card-description">{plugin.description}</span>}
          </button>
          <div className="card-footer">
            {pluginToggle(plugin)}
          </div>
        </article>)}</div>
      </>}

      {page.type === "plugin" && <>
        <button className="text-button back" onClick={() => navigate({ type: "plugins" })}>← Plugins</button>
        {!selectedPlugin ? <p className="card panel quiet">{pluginLoading ? "Reading installed plugins…" : "This plugin is unavailable in the current inventory."}</p> : <>
          <header><div><h1>{selectedPlugin.name}</h1>
            <p>{selectedPlugin.marketplace}{selectedPlugin.version && " · " + selectedPlugin.version}</p></div>
            {pluginToggle(selectedPlugin)}
          </header>
          <div className="detail-grid">
            <section className="card panel">
              <h2>Plugin details</h2>
              {selectedPlugin.description && <p className="plugin-description">{selectedPlugin.description}</p>}
              <code className="path quiet">{selectedPlugin.id}</code>
              <CodexHandoffBar
                api={api}
                title=""
                pluginId={selectedPlugin.id}
                disabled={busy}
                onStatus={setMessage}
                onError={setError}
              />
            </section>
            <section className="card panel">
              <h2>Projects & loadouts</h2>
              {pluginProjects.length ? <ul className="files">{pluginProjects.map(item => <li className="loadout-row" key={item.id}>
                <button className="text-button" onClick={() => navigate({ type: "project", id: item.id })}>{item.name}</button>
                <button disabled={busy} onClick={() => void run(() => api.removePluginFromProject(item.id, selectedPlugin.id))}>Remove</button>
              </li>)}</ul> : <p className="quiet">Not assigned to any project yet.</p>}
              <div className="row-actions lower">
                <select aria-label="Assign plugin to project" value={projectChoice} onChange={event => setProjectChoice(event.target.value)} disabled={busy}>
                  <option value="">Choose a project</option>
                  {view.projects.filter(item => !pluginProjects.some(assigned => assigned.id === item.id))
                    .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <button className="primary" disabled={busy || !projectChoice} onClick={() => void run(async () => {
                  await api.assignPluginToProject(projectChoice, { id: selectedPlugin.id, name: selectedPlugin.name });
                  setProjectChoice("");
                  setMessage("Plugin assigned to project.");
                })}>Assign to project</button>
              </div>
              {pluginLoadouts.length ? <ul className="files lower">{pluginLoadouts.map(item => <li className="loadout-row" key={item.id}>
                <button className="text-button" onClick={() => navigate({ type: "loadout", id: item.id })}>{item.name}</button>
              </li>)}</ul> : <p className="quiet lower">This plugin is in no loadouts yet.</p>}
              <div className="actions"><button disabled={busy} onClick={() => openLoadout({ type: "plugin", plugin: selectedPlugin })}>Add to loadout</button></div>
            </section>
            <PluginContents key={selectedPlugin.id + ":" + selectedPlugin.version} plugin={selectedPlugin} busy={busy} openSkill={skill =>
              void run(async () => {
                const text = await api.readPluginSkill(selectedPlugin.id, selectedPlugin.version, skill.path);
                setOverlay({ kind: "bundled-skill", name: skill.name, subtitle: "Bundled SKILL.md", text });
              }, false)} />
          </div>
        </>}
      </>}

      {page.type === "loadouts" && <>
        <header><div><h1>Loadouts</h1><p>Save skills and plugins together for a workflow.</p></div></header>
        <form className="filters" aria-label="Create loadout" onSubmit={event => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get("name") ?? "");
          void run(async () => navigate({ type: "loadout", id: await api.createLoadout(name) }));
        }}>
          <input name="name" aria-label="New loadout" placeholder="Loadout name" maxLength={80} required />
          <button className="primary" disabled={busy}>Create loadout</button>
        </form>
        {!view.loadouts.length && <p className="card panel quiet">Create a loadout to get started.</p>}
        <div className="card-grid">{view.loadouts.map(item => <article className="card" key={item.id}>
          <button className="card-open" onClick={() => navigate({ type: "loadout", id: item.id })}>
            <strong>{item.name}</strong><span className="quiet">{item.skillIds.length} skills · {item.plugins.length} plugins</span>
          </button>
        </article>)}</div>
      </>}

      {loadout && <>
        <button className="text-button back" onClick={() => navigate({ type: "loadouts" })}>← Loadouts</button>
        <header><div><h1>{loadout.name}</h1><p>Save skills and plugins together, then deploy to a project.</p></div>
          <div className="row-actions">
            <select aria-label="Target project for loadout" value={projectChoice} onChange={event => setProjectChoice(event.target.value)} disabled={busy}>
              <option value="">Choose a project</option>
              {view.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <button className="primary" disabled={busy || !projectChoice} onClick={() => previewLoadout(loadout.id, projectChoice)}>Deploy to project</button>
          </div>
        </header>
        <div className="detail-grid">
          <section className="card panel">
            <h2>Skills</h2>
            {!loadout.skillIds.length && <p className="quiet">No skills in this loadout.</p>}
            {view.skills.filter(item => loadout.skillIds.includes(item.id)).map(item => <div className="loadout-row" key={item.id}>
              <button className="text-button" onClick={() => navigate({ type: "skill", id: item.id })}>{item.name}</button>
              <button disabled={busy} aria-label={`Remove skill ${item.name}`} onClick={() => void run(() => api.removeFromLoadout(item.id, loadout.id))}>Remove</button>
            </div>)}
            <div className="row-actions lower">
              <select aria-label="Loadout skill" value={skillChoice} onChange={event => setSkillChoice(event.target.value)}>
                <option value="">Choose a skill</option>
                {view.skills.filter(item => !loadout.skillIds.includes(item.id)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <button disabled={busy || !skillChoice} onClick={() => void run(async () => {
                await api.addToLoadout(skillChoice, loadout.id, "");
                setSkillChoice("");
              })}>Add skill</button>
            </div>
          </section>
          <section className="card panel">
            <h2>Plugins</h2>
            {!loadout.plugins.length && <p className="quiet">No plugins in this loadout.</p>}
            {loadout.plugins.map(item => {
              const installed = plugins?.find(plugin => plugin.id === item.id);
              return <div className="loadout-row" key={item.id}>
                <div>{installed
                  ? <button className="text-button" onClick={() => navigate({ type: "plugin", id: item.id })}>{installed.name}</button>
                  : <strong>{item.name}</strong>}
                  <p className="quiet">{installed ? installed.enabled ? "Enabled in Codex" : "Disabled in Codex" : pluginInventory?.coverage === "installed" ? "Missing in Codex" : "Status unavailable"}</p></div>
                <div className="row-actions">
                  {installed && pluginToggle(installed)}
                  <button disabled={busy} aria-label={`Remove plugin ${item.name}`} onClick={() => void run(() => api.removePluginFromLoadout(loadout.id, item.id))}>Remove</button>
                </div>
              </div>;
            })}
            {pluginLoading && <p className="quiet" role="status">Reading installed plugins…</p>}
            {pluginError && <p className="notice error" role="alert">{pluginError}</p>}
            {pluginCoverageNote && <p className="notice" role="status">{pluginCoverageNote}</p>}
            <div className="row-actions lower">
              <select aria-label="Loadout plugin" value={pluginChoice} disabled={!plugins || pluginLoading} onChange={event => setPluginChoice(event.target.value)}>
                <option value="">Choose a plugin</option>
                {plugins?.filter(item => !loadout.plugins.some(member => member.id === item.id))
                  .map(item => <option key={item.id} value={item.id}>{item.name} · {item.marketplace}</option>)}
              </select>
              <button disabled={busy || !pluginChoice || !plugins} onClick={() => void run(async () => {
                const selected = plugins?.find(item => item.id === pluginChoice);
                if (selected) await api.addPluginToLoadout(loadout.id, selected);
                setPluginChoice("");
              })}>Add plugin</button>
              <button disabled={pluginLoading} onClick={() => void refreshPlugins()}>Refresh plugins</button>
            </div>
          </section>
        </div>
      </>}

      {page.type === "mcp" && <McpPage api={api} onOpenPlugin={pluginId => navigate({ type: "plugin", id: pluginId })} />}
    </main>

    {overlay?.kind === "deploy" && <Modal title="Confirm deployment" busy={busy} error={error} close={close}>
      <p>Deploy <strong>{overlay.review.skillName}</strong> to <strong>{overlay.review.projectName}</strong>.</p>
      <code className="path">{overlay.review.destination}</code>
      {!!overlay.review.replaces.length && <p>Once Codex verifies the global copy, it will replace the project copies in{" "}
        <strong>{overlay.review.replaces.map(item => item.projectName).join(", ")}</strong>.
        If you turn global off later, those projects will stop receiving this skill.</p>}
      <details><summary>{overlay.review.files.length} files</summary><ul className="files">{overlay.review.files.map(file => <li key={file}>{file}</li>)}</ul></details>
      <div className="actions"><button className="primary" disabled={busy} onClick={() => apply(overlay.review)}>Deploy</button>
        <button disabled={busy} onClick={close}>Cancel</button></div>
    </Modal>}

    {overlay?.kind === "deploy-loadout" && <Modal title={`Deploy ${overlay.review.loadoutName}`} busy={busy} error={error} close={close}>
      <p>Apply loadout <strong>{overlay.review.loadoutName}</strong> to <strong>{overlay.review.projectName}</strong>.</p>
      {!!overlay.review.skills.length && <>
        <h3 style={{ margin: "0.75rem 0 0.25rem", fontSize: "0.95rem" }}>Skills</h3>
        <ul className="files">{overlay.review.skills.map(item => <li className="loadout-row" key={item.skillId}>
          <div><strong>{item.skillName}</strong><p className="quiet">{item.detail}</p></div>
          <span className={item.status === "ready" ? "badge good" : item.status === "conflict" ? "badge warning" : "badge"}>{item.status}</span>
        </li>)}</ul>
      </>}
      {!!overlay.review.plugins.length && <>
        <h3 style={{ margin: "0.75rem 0 0.25rem", fontSize: "0.95rem" }}>Plugins</h3>
        <ul className="files">{overlay.review.plugins.map(item => <li className="loadout-row" key={item.pluginId}>
          <div><strong>{item.name}</strong><p className="quiet">{item.assignedToProject ? "Already assigned to project" : "Will assign to project"}</p></div>
          <span className={item.status === "enabled" ? "badge good" : item.status === "disabled" || item.status === "missing" ? "badge warning" : "badge"}>{item.status}</span>
        </li>)}</ul>
        {overlay.review.plugins.some(item => item.status === "disabled") && <label className="row-actions lower" style={{ fontWeight: 400 }}>
          <input type="checkbox" checked={overlay.enablePlugins}
            onChange={event => setOverlay({ ...overlay, enablePlugins: event.target.checked })}
            style={{ width: "1rem", height: "1rem", minHeight: "auto", padding: 0 }} />
          Enable disabled plugins in Codex
        </label>}
      </>}
      <div className="actions">
        <button className="primary" disabled={busy} onClick={() => applyLoadout(overlay.review, overlay.enablePlugins)}>Apply loadout</button>
        <button disabled={busy} onClick={close}>Cancel</button>
      </div>
    </Modal>}

    {overlay?.kind === "remove" && <Modal title="Remove global deployment" busy={busy} error={error} close={close}>
      <p>Remove this skill from global discovery in every project. Its library copy will stay in Spellbook.</p>
      <div className="actions"><button className="danger" disabled={busy} onClick={() => remove(overlay.deployment)}>Remove globally</button>
        <button disabled={busy} onClick={close}>Cancel</button></div>
    </Modal>}

    {overlay?.kind === "uninstall" && <Modal title="Uninstall skill" busy={busy} error={error} close={close}>
      {active.some(entry => entry.skillId === overlay.skill.id)
        ? <p>Remove its deployments first. Then you can uninstall the library copy.</p>
        : <p>Remove <strong>{overlay.skill.name}</strong> from your library and loadouts. The original source stays in place.</p>}
      <div className="actions"><button className="danger" disabled={busy || active.some(entry => entry.skillId === overlay.skill.id)}
        onClick={() => void run(async () => {
          await api.uninstall(overlay.skill.id);
          setOverlay(null);
          navigate({ type: "library" });
          setMessage("Skill uninstalled.");
        })}>Uninstall</button><button disabled={busy} onClick={close}>Cancel</button></div>
    </Modal>}

    {overlay?.kind === "edit" && <Modal title="Edit SKILL.md" busy={busy} error={error} close={close}>
      <p className="quiet">This edits the library copy. Existing deployments keep their current files.</p>
      <textarea aria-label="SKILL.md" className="editor" value={overlay.text} maxLength={1024 * 1024} disabled={busy}
        onChange={event => setOverlay({ ...overlay, text: event.target.value })} />
      <div className="actions"><button className="primary" disabled={busy} onClick={() => void run(async () => {
        await api.saveSkill(overlay.skill.id, overlay.text);
        setDocuments({ id: overlay.skill.id, data: await api.documents(overlay.skill.id) });
        setOverlay(null);
        setMessage("Library copy saved.");
      })}>Save skill</button><button disabled={busy} onClick={close}>Cancel</button></div>
    </Modal>}

    {overlay?.kind === "bundled-skill" && <Modal title={overlay.name} busy={false} error="" close={close}>
      <p className="quiet path">{overlay.subtitle}</p>
      <pre>{overlay.text}</pre>
      <div className="actions"><button onClick={close}>Close</button></div>
    </Modal>}

    {overlay?.kind === "loadout" && <Modal title="Add to loadout" busy={busy} error={error} close={close}>
      <form onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name") ?? "");
        void run(async () => {
          if (overlay.target.type === "skill") await api.addToLoadout(overlay.target.skill.id, loadoutChoice || null, name);
          else await api.addPluginToLoadout(loadoutChoice || null, overlay.target.plugin, name);
          setOverlay(null);
          setMessage("Added to loadout.");
        });
      }}>
        <label>Loadout<select aria-label="Choose loadout" value={loadoutChoice} onChange={event => setLoadoutChoice(event.target.value)}>
          <option value="">Create a new loadout</option>
          {loadoutOptions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {!loadoutChoice && <label>New loadout name<input name="name" maxLength={80} required /></label>}
        <div className="actions"><button className="primary" disabled={busy}>{overlay.target.type === "skill" ? "Add skill" : "Add plugin"}</button><button type="button" disabled={busy} onClick={close}>Cancel</button></div>
      </form>
    </Modal>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<App />);
