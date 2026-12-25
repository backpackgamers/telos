// Finding goals, the ones that have left the board too, by what they say and how they ended.
import { useEffect, useState } from "react";
import { get, nameOf, type Found, type FoundGoal, type FoundText, type ProjectSummary } from "./api.ts";
import { href } from "./router.ts";
import { ago, COLUMNS, Errors, Status } from "./ui.tsx";

/** In the scope that's every project's. */
const ALL = "all";

/** `scope` is a project's id or "all". Both are in the address, so coming back from a goal finds them again. */
export function SearchPage({ projects, scope = ALL, words = "" }: { projects: ProjectSummary[]; scope: string | undefined; words: string | undefined }) {
  const [typed, setTyped] = useState(words);
  const [found, setFound] = useState<Found>();
  const [errors, setErrors] = useState<string[]>();
  // Replaced, so Back leaves the page rather than going through each letter.
  const address = (to: string, text: string) => location.replace(href("search", to, ...(text.trim() ? [text] : [])));

  useEffect(() => {
    if (!typed.trim()) return setFound(undefined);
    let current = true;
    const timer = setTimeout(() => {
      address(scope, typed);
      get<Found>(`/api/search?words=${encodeURIComponent(typed)}${scope === ALL ? "" : `&project=${encodeURIComponent(scope)}`}`).then(
        (result) => current && (setFound(result), setErrors(undefined)),
        (err: Error) => current && setErrors([err.message]),
      );
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [typed, scope]);

  const count = found?.goals.length ?? 0;
  return (
    <main className="page">
      <div className="page-inner search">
        <h1>Search</h1>
        <div className="row wrap">
          <input className="input grow" type="search" aria-label="Search goals" placeholder="Titles, objectives and results" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
          <select className="input" aria-label="Where" value={scope} onChange={(e) => address(e.target.value, typed)}>
            <option value={ALL}>All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <Errors errors={errors} />
        {found && (
          <span className="muted small" role="status">
            {found.more ? `The best ${count} matches: add a word to narrow them down` : count === 0 ? "No goals have all of those words" : count === 1 ? "1 goal" : `${count} goals`}
          </span>
        )}
        {count > 0 && (
          <div className="panel">
            <table className="table">
              <tbody>
                {found!.goals.map((hit) => (
                  <Hit key={hit.goal.id} hit={hit} project={scope === ALL ? projects.find((p) => p.id === hit.goal.projectId)?.name : undefined} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}

function Hit({ hit: { goal, title, text }, project }: { hit: FoundGoal; project: string | undefined }) {
  const [, label, tone] = COLUMNS.find(([c]) => c === goal.column) ?? COLUMNS[0]!;
  return (
    <tr>
      <td>
        <a href={href("p", goal.projectId, "g", goal.id)}>
          <b>
            <Marked text={title} />
          </b>
        </a>
        {text && (
          <div className="muted small">
            <Marked text={text} />
          </div>
        )}
      </td>
      <td>
        <Status tone={tone}>{label}</Status>
      </td>
      {project !== undefined && <td className="small muted">{project}</td>}
      <td className="small muted">{goal.loop ? `↻ ${nameOf(goal.loop)}` : ""}</td>
      <td className="small muted">{ago(goal.lastAt)}</td>
    </tr>
  );
}

const Marked = ({ text }: { text: FoundText }) => text.map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : part.text));
