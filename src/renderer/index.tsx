import React, { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { globalScope } from "../shared/contracts.js";
import type { Deployment, Review, Skill, SkillDocuments, SkillMetadata, SpellbookApi, View } from "../shared/contracts.js";
import "./style.css";

declare global { interface Window { spellbook: SpellbookApi } }
const api = window.spellbook;
const empty: View = { skills: [], projects: [], deployments: [], loadouts: [] };
const explain = (value: unknown) => String(value instanceof Error ? value.message : value)
  .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/u, "");

type Page = { type: "library" | "projects" } | { type: "skill" | "project"; id: string };
type Overlay =
  | { kind: "deploy"; review: Review }
  | { kind: "remove"; deployment: Deployment }
  | { kind: "uninstall"; skill: Skill }
  | { kind: "edit"; skill: Skill; text: string }
  | { kind: "loadout"; skill: Skill };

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
      <label>Category<input name="category" defaultValue={skill.category} maxLength={60} /></label>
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

function App() {
  const [view, setView] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState<Page>({ type: "library" });
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [projectChoice, setProjectChoice] = useState("");
  const [skillChoice, setSkillChoice] = useState("");
  const [loadoutChoice, setLoadoutChoice] = useState("");
  const [documents, setDocuments] = useState<{ id: string; data: SkillDocuments } | null>(null);
  const [inspected, setInspected] = useState<Record<string, Deployment>>({});
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const active = view.deployments.map(deployment => inspected[deployment.id] ?? deployment);
  const skill = page.type === "skill" ? view.skills.find(item => item.id === page.id) : undefined;
  const project = page.type === "project" ? view.projects.find(item => item.id === page.id) : undefined;
  const document = documents?.id === skill?.id ? documents?.data : undefined;
  const availableCategories = [...new Set(view.skills.map(item => item.category).filter(Boolean))].sort();

  useEffect(() => {
    void api.view().then(setView).catch(value => setError(explain(value))).finally(() => setLoading(false));
  }, []);

  function navigate(next: Page) {
    setPage(next);
    setProjectChoice("");
    setSkillChoice("");
    setError("");
    setMessage("");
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
    setMessage(deployed.observation.status === "verified" ? `Deployed to ${review.projectName}.` : deployed.observation.detail);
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
  const projectDeployments = project ? active.filter(item => item.projectId === project.id || item.projectId === globalScope) : [];
  const eligible = view.skills.filter(item => !projectDeployments.some(deployment => deployment.skillId === item.id));
  const displayError = !overlay && error;
  const close = () => { setOverlay(null); setError(""); };

  return <div className="app">
    <aside className="rail" aria-label="Spellbook">
      <div className="brand"><span className="brand-mark" aria-hidden="true">S</span> Spellbook</div>
      <nav aria-label="Workspace">
        <button aria-current={page.type === "library" || page.type === "skill" ? "page" : undefined}
          onClick={() => navigate({ type: "library" })}>Skill library</button>
        <button aria-current={page.type === "projects" || page.type === "project" ? "page" : undefined}
          onClick={() => navigate({ type: "projects" })}>Projects</button>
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
              <div className="sample"><strong>Use in Codex</strong><p>Open a new chat in a project where the skill is deployed.</p><code>{"Use $" + skill.name + " to help with [describe your task]."}</code></div>}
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
              <span>{item.name}</span><button disabled={busy} aria-label={`Remove from ${item.name}`}
                onClick={() => void run(async () => api.removeFromLoadout(skill.id, item.id))}>Remove</button>
            </li>)}</ul> : <p className="quiet">No loadouts yet.</p>}
            <div className="actions"><button disabled={busy} onClick={() => { setLoadoutChoice(""); setOverlay({ kind: "loadout", skill }); }}>Add to loadout</button></div>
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
            <span className="quiet">{active.filter(entry => entry.projectId === item.id || entry.projectId === globalScope).length} deployments</span>
          </button>
        </article>)}</div>
        {!view.projects.length && <p className="card panel quiet">Add a project folder to manage its skill deployments.</p>}
      </>}

      {project && <>
        <button className="text-button back" onClick={() => navigate({ type: "projects" })}>← Projects</button>
        <header><div><h1>{project.name}</h1><p className="path">{project.root}</p></div></header>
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
        </section>
      </>}
    </main>
    {overlay?.kind === "deploy" && <Modal title="Confirm deployment" busy={busy} error={error} close={close}>
      <p>Deploy <strong>{overlay.review.skillName}</strong> to <strong>{overlay.review.projectName}</strong>.</p>
      <code className="path">{overlay.review.destination}</code>
      <details><summary>{overlay.review.files.length} files</summary><ul className="files">{overlay.review.files.map(file => <li key={file}>{file}</li>)}</ul></details>
      <div className="actions"><button className="primary" disabled={busy} onClick={() => apply(overlay.review)}>Deploy</button>
        <button disabled={busy} onClick={close}>Cancel</button></div>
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
    {overlay?.kind === "loadout" && <Modal title="Add to loadout" busy={busy} error={error} close={close}>
      <form onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name") ?? "");
        void run(async () => {
          await api.addToLoadout(overlay.skill.id, loadoutChoice || null, name);
          setOverlay(null);
          setMessage("Added to loadout.");
        });
      }}>
        <label>Loadout<select value={loadoutChoice} onChange={event => setLoadoutChoice(event.target.value)}>
          <option value="">Create a new loadout</option>
          {view.loadouts.filter(item => !item.skillIds.includes(overlay.skill.id)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {!loadoutChoice && <label>New loadout name<input name="name" maxLength={80} required /></label>}
        <div className="actions"><button className="primary" disabled={busy}>Add skill</button><button type="button" disabled={busy} onClick={close}>Cancel</button></div>
      </form>
    </Modal>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<App />);
