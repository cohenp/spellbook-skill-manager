import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Deployment, Review, SpellbookApi, View } from "../shared/contracts.js";
import "./style.css";

declare global { interface Window { spellbook: SpellbookApi } }
const api = window.spellbook;
const empty: View = { skills: [], projects: [], assignments: [], deployments: [] };
const friendlyError = (value: unknown) => String(value instanceof Error ? value.message : value)
  .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/u, "");

function deploymentText(deployment: Deployment) {
  if (deployment.conflict) return "Conflict";
  if (deployment.state === "undone") return "Undone";
  if (deployment.state === "failed") return "Apply failed";
  if (deployment.state !== "applied") return "Pending";
  if (deployment.observation.status === "verified") return "Verified";
  if (deployment.observation.status === "disabled") return "Disabled in Codex";
  return "Copied · verification pending";
}

function App() {
  const [view, setView] = useState(empty);
  const [skillId, setSkill] = useState("");
  const [projectId, setProject] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const skill = view.skills.find(item => item.id === skillId) ?? view.skills[0];
  const project = view.projects.find(item => item.id === projectId) ?? view.projects[0];
  const assigned = !!skill && !!project &&
    view.assignments.some(item => item.skillId === skill.id && item.projectId === project.id);
  const deployment = view.deployments.find(item => item.skillId === skill?.id && item.projectId === project?.id);

  useEffect(() => { void api.view().then(setView).catch(value => setError(friendlyError(value))); }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (value) {
      setError(friendlyError(value));
    } finally {
      try { setView(await api.view()); } catch (value) { setError(friendlyError(value)); }
      setBusy(false);
    }
  }

  const importSkill = () => void run(async () => {
    const imported = await api.importSkill();
    if (imported) {
      setSkill(imported.id);
      setReview(null);
      setMessage("Imported into the library. Codex is unchanged.");
    }
  });

  const addProject = () => void run(async () => {
    const added = await api.addProject();
    if (added) { setProject(added.id); setReview(null); }
  });

  const saveAssignment = () => void run(async () => {
    if (!skill || !project) return;
    setReview(null);
    if (assigned) {
      await api.unassign(skill.id, project.id);
      setMessage("Unassigned from the project. Codex files are unchanged.");
    } else {
      await api.assign(skill.id, project.id);
      setMessage("Assignment saved. Nothing has been deployed.");
    }
  });

  const openReview = () => void run(async () => {
    if (skill && project) setReview(await api.preview(skill.id, project.id));
  });

  const apply = () => void run(async () => {
    if (!review) return;
    setReview(null);
    const action = await api.apply(review.token);
    setMessage(action.observation.detail);
  });

  const undo = () => void run(async () => {
    if (!deployment) return;
    await api.undo(deployment.id);
    setMessage("Deployment undone. The library copy and any saved assignment were kept.");
  });

  return (
    <div className="app">
      <aside className="rail" aria-label="Spellbook">
        <div className="brand"><span className="brand-mark" aria-hidden="true">S</span> Spellbook</div>
        <div className="rail-label">Workspace</div>
        <div className="rail-current">Skill library</div>
        <p>Local development preview</p>
      </aside>
      <main>
        <header>
          <div><h1>Skill library</h1><p>Import a skill, choose a project, then review the deployment.</p></div>
          <button className="primary" disabled={busy} onClick={importSkill}>Import skill folder</button>
        </header>

        {error && <p className="notice error" role="alert">{error}</p>}
        {message && <p className="notice" role="status">{message}</p>}
        {busy && <p className="quiet" role="status">Working…</p>}

        <div className="workspace">
          <section className="card" aria-labelledby="library-heading">
            <div className="card-head"><h2 id="library-heading">Library</h2><span>{view.skills.length} {view.skills.length === 1 ? "skill" : "skills"}</span></div>
            {view.skills.length === 0 && <p className="empty">Import a local folder containing a SKILL.md file to start.</p>}
            <ul className="skill-list">
              {view.skills.map(item => (
                <li key={item.id}>
                  <button className="skill-row" aria-pressed={item.id === skill?.id} disabled={busy} onClick={() => { setSkill(item.id); setReview(null); }}>
                    <strong>{item.name}</strong><span>{item.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="card detail" aria-label={review ? "Review deployment" : "Project deployment"}>
            {review ? (
              <>
                <h2>Review deployment</h2>
                <p className="quiet">Spellbook will copy <strong>{review.skillName}</strong> to <strong>{review.projectName}</strong>.</p>
                <code className="path">{review.destination}</code>
                <p className="quiet">{review.files.length} files · One project</p>
                <ul className="files">{review.files.map(file => <li key={file}><code>{file}</code></li>)}</ul>
                <div className="actions">
                  <button className="primary" disabled={busy} onClick={apply}>Apply deployment</button>
                  <button disabled={busy} onClick={() => setReview(null)}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                <h2>{skill ? skill.name : "Project deployment"}</h2>
                {skill && (
                  <details className="package">
                    <summary>Package files</summary>
                    <p className="quiet path">{skill.source}</p>
                    <ul className="files">{skill.files.map(file => <li key={file}><code>{file}</code></li>)}</ul>
                  </details>
                )}
                <div className="project-controls">
                  <label htmlFor="project">Project</label>
                  <div className="project-input">
                    <select id="project" value={project?.id ?? ""} disabled={busy} onChange={event => { setProject(event.target.value); setReview(null); }}>
                      {!project && <option value="">Choose a project folder</option>}
                      {view.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                    <button disabled={busy} onClick={addProject}>Add project</button>
                  </div>
                  {project && <p className="quiet path">{project.root}</p>}
                </div>
                {skill && project && (
                  <>
                    <dl className="states">
                      <div><dt>Saved setup</dt><dd>{assigned ? "Assigned" : "Not assigned"}</dd></div>
                      <div><dt>Deployment</dt><dd>{deployment ? deploymentText(deployment) : "Library only"}</dd></div>
                    </dl>
                    {deployment?.conflict ? <p className="notice error">The deployed files or ownership marker changed outside Spellbook. The files were left in place.</p>
                      : deployment && <p className="quiet">{deployment.observation.detail}</p>}
                    <div className="actions">
                      <button disabled={busy} onClick={saveAssignment}>{assigned ? "Unassign skill" : "Assign skill"}</button>
                      {assigned && (!deployment || deployment.state === "undone" || deployment.state === "failed") &&
                        <button className="primary" disabled={busy} onClick={openReview}>Review deployment</button>}
                      {deployment?.state === "applied" &&
                        <button disabled={busy || deployment.conflict} onClick={undo}>Undo deployment</button>}
                      {deployment && <button disabled={busy} onClick={() => void run(async () => {})}>Refresh status</button>}
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
