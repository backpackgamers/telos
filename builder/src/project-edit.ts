// Reading and changing one value of a project file's text, for a form beside the text. The
// rest of the file, comments included, stays as it was. It needs only yaml, so a page can
// use it as you type: what's right in a project is checkProject's.
import { isMap, isNode, isScalar, parseDocument, stringify, type Document, type Pair, type YAMLMap } from "yaml";

export type ProjectSection = "workspace" | "guardrails" | "vars";
type Sections = Record<ProjectSection, Record<string, unknown>>;

/** Its sections as they're written, right or not. An error if a form can't show them. */
export function projectSections(text: string): { ok: true; sections: Sections } | { ok: false; error: string } {
  const doc = parseDocument(text);
  const wrong = doc.errors[0];
  if (wrong) return { ok: false, error: `The YAML can't be read: ${wrong.message.split("\n")[0]!.replace(/:$/, "")}` };
  let file: unknown;
  try {
    file = doc.toJS();
  } catch (err) {
    return { ok: false, error: `The YAML can't be read: ${(err as Error).message}` };
  }
  if (!isObject(file)) return { ok: false, error: "The YAML isn't a project file" };
  const sections: Sections = { workspace: {}, guardrails: {}, vars: {} };
  for (const name of Object.keys(sections) as ProjectSection[]) {
    const section = file[name] ?? {};
    if (!isObject(section)) return { ok: false, error: `${name} must be names and values` };
    sections[name] = section;
  }
  return { ok: true, sections };
}

/** The text with `section`'s `key` set to `value`, or without it when that's undefined. Text that can't be read is left as it is. */
export function editProject(text: string, section: ProjectSection, key: string, value: string | number | boolean | undefined): string {
  const read = projectSections(text);
  if (!read.ok) return text;
  const wanted = parseDocument(text).toJS() as Record<string, unknown>;
  const values = { ...read.sections[section] };
  if (value === undefined) delete values[key];
  else values[key] = value;
  if (Object.keys(values).length > 0) wanted[section] = values;
  else delete wanted[section];

  const edited = inPlace(text, section, key, value);
  // Checked, since YAML can be written in more ways than are edited in place.
  if (edited !== undefined && reads(edited, wanted)) return edited;
  const doc = parseDocument(text);
  if (section in wanted) {
    if (value !== undefined) isMap(doc.get(section, true)) ? doc.setIn([section, key], value) : doc.set(section, doc.createNode({ [key]: value }));
    else doc.deleteIn([section, key]);
  } else doc.delete(section);
  return doc.toString({ lineWidth: 0 });
}

function inPlace(text: string, section: string, key: string, value: string | number | boolean | undefined): string | undefined {
  const doc = parseDocument(text);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const map = doc.get(section, true);
  if (!isMap(map)) {
    if (value === undefined) return text;
    if (map !== undefined || doc.has(section)) return undefined;
    return `${text}${text === "" || text.endsWith("\n") ? "" : eol}${section}:${eol}  ${written(key)}: ${written(value)}${eol}`;
  }
  const pair = pairOf(map, key);
  if (value !== undefined && pair) {
    const range = isNode(pair.value) ? pair.value.range : undefined;
    if (!range || range[0] === range[1]) return undefined;
    // A block of text (|) ends with its line.
    const end = text.slice(range[0], range[1]).endsWith("\n") ? eol : "";
    return text.slice(0, range[0]) + written(value, map.flow) + end + text.slice(range[1]);
  }
  if (map.flow) return undefined;
  if (value !== undefined) {
    const last = map.items.at(-1);
    const start = last && startOf(last);
    if (start === undefined) return undefined;
    const at = lineEnd(text, endOf(last!) ?? start);
    const indent = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
    return `${text.slice(0, at)}${text[at - 1] === "\n" ? "" : eol}${indent}${written(key)}: ${written(value)}${eol}${text.slice(at)}`;
  }
  if (!pair) return text;
  // With its last value, the section goes.
  const gone = map.items.length === 1 ? pairOf(doc.contents as YAMLMap, section)! : pair;
  const start = startOf(gone);
  if (start === undefined) return undefined;
  return text.slice(0, text.lastIndexOf("\n", start - 1) + 1) + text.slice(lineEnd(text, endOf(pair) ?? startOf(pair)!));
}

/** Quoted when YAML would read it as something else, such as a branch named 123. */
function written(value: string | number | boolean, flow = false): string {
  if (typeof value !== "string") return String(value);
  return /[\r\n]/.test(value) || (flow && !/^[\w./-]+$/.test(value)) ? JSON.stringify(value) : stringify(value, { lineWidth: 0 }).trimEnd();
}

const pairOf = (map: YAMLMap, key: string): Pair | undefined => map.items.find((p) => (isScalar(p.key) ? String(p.key.value) : undefined) === key);
const startOf = (pair: Pair) => (isNode(pair.key) ? pair.key.range?.[0] : undefined);
const endOf = (pair: Pair) => (isNode(pair.value) ? pair.value.range?.[1] : undefined);

/** The start of the line after the one `at` is in, or `at` when that's one. */
function lineEnd(text: string, at: number): number {
  if (text[at - 1] === "\n") return at;
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end + 1;
}

function reads(text: string, wanted: unknown): boolean {
  const doc: Document = parseDocument(text);
  return doc.errors.length === 0 && JSON.stringify(doc.toJS()) === JSON.stringify(wanted);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
