// The page: the header, and the screen the route names.
import { useEffect, useRef, useState } from "react";
import { useGoals, useLibrary, useProjects, useSetup, type ProjectSummary } from "./api.ts";
import { AddProject } from "./AddProject.tsx";
import { BoardPage } from "./BoardPage.tsx";
import { Doctor, setupProblem } from "./Doctor.tsx";
import { GeneralSettings } from "./GeneralSettings.tsx";
import { LibraryPage } from "./LibraryPage.tsx";
import { OverviewPage } from "./OverviewPage.tsx";
import { ProjectPage } from "./ProjectPage.tsx";
import { go, href, lastProject, useRoute } from "./router.ts";
import { SearchPage } from "./SearchPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { Icon } from "./ui.tsx";

export function App() {
  const route = useRoute();
  const projects = useProjects();
  const library = useLibrary();
  const setup = useSetup();
  const { goals, addGoals, connected } = useGoals();
  const [section, id, sub, subId] = route;

  // Where to go when the route doesn't say: your last project, or the first.
  const list = projects.data;
  const current = section === "p" ? list?.find((p) => p.id === id) : undefined;
  useEffect(() => {
    if (!list) return;
    if (section === undefined || (section === "p" && !current)) {
      const last = list.find((p) => p.id === lastProject.get()) ?? list[0];
      if (last) go("p", last.id);
      else if (section !== undefined) go();
    }
    if (current) lastProject.set(current.id);
  }, [list, section, current]);

  // While the board can't be reached, try again every few seconds. The goals' stream reconnects by itself.
  const unreachable = projects.error !== undefined;
  useEffect(() => {
    if (!unreachable) return;
    const timer = setInterval(() => void projects.reload().then(library.reload).then(setup.reload), 3000);
    return () => clearInterval(timer);
  }, [unreachable, projects.reload, library.reload, setup.reload]);

  const waiting = goals?.filter((g) => g.column === "input").length ?? 0;
  useEffect(() => {
    document.title = `${waiting > 0 ? `(${waiting}) ` : ""}Telos`;
  }, [waiting]);
  const shown = current ?? list?.find((p) => p.id === lastProject.get()) ?? list?.[0];

  const problem = setupProblem(setup.data);

  let screen;
  if (unreachable) screen = <Unreachable />;
  else if (!list || !goals) screen = <main className="page muted">Loading…</main>;
  else if (section === "new" || (list.length === 0 && section !== "doctor" && section !== "general"))
    screen = <AddProject first={list.length === 0} library={library.data} reloadLibrary={library.reload} onAdded={async (id) => (await projects.reload(), go("p", id))} />;
  else if (section === "search") screen = <SearchPage projects={list} scope={id} words={sub} />;
  else if (section === "overview") screen = <OverviewPage projects={list} goals={goals} />;
  else if (section === "library")
    screen = (
      <SettingsPage tab={id === "loops" ? id : "agents"}>
        <LibraryPage key={id} kind={id === "loops" ? id : "agents"} name={sub} library={library} setup={setup.data} goals={goals} />
      </SettingsPage>
    );
  else if (section === "general")
    screen = (
      <SettingsPage tab="general">
        <GeneralSettings library={library} />
      </SettingsPage>
    );
  else if (section === "doctor")
    screen = (
      <SettingsPage tab="doctor">
        <Doctor setup={setup.data} error={setup.error} reload={setup.reload} />
      </SettingsPage>
    );
  else if (current && sub === "settings") screen = <ProjectPage key={current.id} project={current} goals={goals} reload={projects.reload} />;
  else if (current) screen = <BoardPage project={current} goals={goals.filter((g) => g.projectId === current.id)} addGoals={addGoals} openId={sub === "g" ? subId : undefined} library={library} />;
  else screen = <main className="page" />;

  return (
    <>
      <header className="app-header">
        <a className="brand" href={href()} aria-label="Telos board">
          <img src="/logo.svg" alt="" />
          Telos
        </a>
        {list && list.length > 0 && shown && <ProjectPicker projects={list} current={shown} />}
        {!connected && goals && <span className="status error">Not connected to the board</span>}
        {!unreachable && problem && section !== "doctor" && (
          <a href={href("doctor")} title="What goals need on this computer">
            <span className="status error">{problem}</span>
          </a>
        )}
        <nav className="app-nav" aria-label="Pages">
          {shown && (
            <a href={href("p", shown.id)} aria-current={section === "p" && sub !== "settings" ? "page" : undefined} title="Board">
              <Icon name="board" />
              <span className="nav-label">Board</span>
            </a>
          )}
          {shown && (
            <a href={href("p", shown.id, "settings")} aria-current={sub === "settings" ? "page" : undefined} title="Project settings">
              <Icon name="folder" />
              <span className="nav-label">Project</span>
            </a>
          )}
          {shown && (
            <a href={href("search", shown.id)} aria-current={section === "search" ? "page" : undefined} title="Search">
              <Icon name="search" />
              <span className="nav-label">Search</span>
            </a>
          )}
          {/* Those are the project's. These are for all of them. */}
          {shown && <span className="nav-divider" />}
          {shown && (
            <a href={href("overview")} aria-current={section === "overview" ? "page" : undefined} title="Overview of every project">
              <Icon name="overview" />
              <span className="nav-label">Overview</span>
              {waiting > 0 && <span className="count" title={`${waiting} need you`}>{waiting}</span>}
            </a>
          )}
          <a href={href("library", "agents")} aria-current={section === "library" || section === "general" || section === "doctor" ? "page" : undefined} title="Settings">
            <Icon name="gear" />
            <span className="nav-label">Settings</span>
          </a>
        </nav>
      </header>
      {screen}
    </>
  );
}

function ProjectPicker({ projects, current }: { projects: ProjectSummary[]; current: ProjectSummary }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!(e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node))) return;
      setOpen(false);
    };
    addEventListener("mousedown", close);
    addEventListener("keydown", close);
    return () => {
      removeEventListener("mousedown", close);
      removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="picker" ref={ref}>
      <button className="project-picker" title="Switch project" aria-expanded={open} onClick={() => setOpen(!open)}>
        {current.name} <span className="path">{current.folder}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="picker-menu" onClick={() => setOpen(false)}>
          {projects.map((p) => (
            <a key={p.id} href={href("p", p.id)} className={p.id === current.id ? "on" : undefined}>
              <b>{p.name}</b>
              <span className="sub mono">{p.folder}</span>
            </a>
          ))}
          <a href={href("new")}>
            <b>+ Add a project</b>
          </a>
        </div>
      )}
    </div>
  );
}

function Unreachable() {
  return (
    <main className="welcome">
      <div className="box">
        <div className="notice error stack tight">
          <strong>The board isn't running</strong>
          {import.meta.env.DEV ? (
            <p>
              <code>pnpm dev</code> starts it beside Vite: its terminal says why it didn't start, or stopped.
            </p>
          ) : (
            <>
              <p>It may have been stopped. Start it again:</p>
              <pre className="block">telos board</pre>
            </>
          )}
          <p className="hint">This page connects by itself once it's up.</p>
        </div>
      </div>
    </main>
  );
}
