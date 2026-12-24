// Reading and changing one part of an agent file's text, for a form beside the text. The
// rest, comments included, stays. It needs only yaml, so a page can use it as you type:
// what's right in an agent is checkLibraryFile's.
import { FRONTMATTER } from "@telos/engine/agent-file";
import { isMap, isScalar, isSeq, parseDocument, type Document, type Scalar, type YAMLSeq } from "yaml";

export const AGENT_TOOLS = ["read", "edit", "shell", "search", "fetch", "skills"] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];

/** An agent file as it's written, right or not. A runner or model that's missing is "". */
export interface AgentFields {
  runner: string;
  model: string;
  /** For shell and fetch, a list is only those commands or sites. */
  tools: Record<AgentTool, boolean | string[]>;
  skills: string[];
  instructions: string;
}

/** An error if a form can't show it. */
export function agentFields(text: string): { ok: true; fields: AgentFields } | { ok: false; error: string } {
  const parts = split(text);
  if (!parts) return { ok: false, error: "It has no settings between two --- lines at the top" };
  const wrong = parts.doc.errors[0];
  if (wrong) return { ok: false, error: `Its settings can't be read: ${wrong.message.split("\n")[0]!.replace(/:$/, "")}` };
  let file: unknown;
  try {
    file = parts.doc.toJS();
  } catch (err) {
    return { ok: false, error: `Its settings can't be read: ${(err as Error).message}` };
  }
  if (typeof file !== "object" || file === null || Array.isArray(file)) return { ok: false, error: "Its settings aren't names and values" };
  const { runner = "", model = "", tools: listed = [], skills = [] } = file as Record<string, unknown>;
  if (typeof (runner ?? "") !== "string" || typeof (model ?? "") !== "string") return { ok: false, error: "Its runner and model must be names" };
  if (!isTexts(skills ?? [])) return { ok: false, error: "Its skills must be a list of names" };
  if (!Array.isArray(listed ?? [])) return { ok: false, error: "Its tools must be a list" };
  const tools: AgentFields["tools"] = { read: false, edit: false, shell: false, search: false, fetch: false, skills: false };
  for (const item of (listed ?? []) as unknown[]) {
    const [name, only] = typeof item === "object" && item !== null ? (Object.entries(item)[0] ?? []) : [item, true];
    const limited = name === "shell" || name === "fetch";
    if (!AGENT_TOOLS.includes(name as AgentTool) || tools[name as AgentTool] !== false || !(only === true || (limited && isTexts(only)))) {
      return { ok: false, error: `A form can't show the tool ${JSON.stringify(item)}` };
    }
    tools[name as AgentTool] = only as true | string[];
  }
  return { ok: true, fields: { runner: (runner ?? "") as string, model: (model ?? "") as string, tools, skills: (skills ?? []) as string[], instructions: parts.instructions } };
}

/** The text with these changed. Text that can't be read is left as it is. */
export function editAgent(text: string, change: Partial<Omit<AgentFields, "tools">>): string {
  const { instructions, skills, ...names } = change;
  return edit(text, instructions, (doc) => {
    for (const [key, value] of Object.entries(names)) {
      if (doc.get(key) === value) continue;
      doc.set(key, value);
      // Quoted only if it needs to be, whatever was there before.
      const node = doc.get(key, true);
      if (isScalar(node)) node.type = "PLAIN";
    }
    if (skills?.length === 0) doc.delete("skills");
    else if (skills) setList(doc, listAt(doc, "skills"), skills);
  });
}

/** The text with a tool given to the agent or not, or, for shell and fetch, only for these commands or sites. */
export function editAgentTool(text: string, tool: AgentTool, value: boolean | string[]): string {
  return edit(text, undefined, (doc) => {
    const tools = listAt(doc, "tools");
    const at = tools.items.findIndex((item) => (isScalar(item) ? item.value === tool : isMap(item) && item.has(tool)));
    const item = tools.items[at];
    if (value === false) {
      if (item) tools.items.splice(at, 1);
    } else if (value === true) {
      tools.items.splice(item ? at : tools.items.length, item ? 1 : 0, doc.createNode(tool));
    } else {
      const only = isMap(item) ? item.get(tool) : undefined;
      if (isSeq(only)) return setList(doc, only, value);
      const limited = doc.createNode({ [tool]: value });
      const list = limited.get(tool);
      if (isSeq(list)) list.flow = true;
      tools.items.splice(item ? at : tools.items.length, item ? 1 : 0, limited);
    }
  });
}

function edit(text: string, instructions: string | undefined, change: (doc: Document) => void): string {
  const parts = split(text);
  if (!parts || !agentFields(text).ok) return text;
  const { open, close, doc } = parts;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  change(doc);
  const settings = doc.toString({ lineWidth: 0, flowCollectionPadding: false }).trimEnd();
  const below = instructions === undefined ? parts.below : `\n${instructions}${instructions.endsWith("\n") ? "" : "\n"}`;
  return [open, settings, close, below].map((part) => part.replaceAll("\r\n", "\n").replaceAll("\n", eol)).join("");
}

/** What's between the --- lines, and below them. */
function split(text: string) {
  const match = FRONTMATTER.exec(text);
  if (!match) return undefined;
  const [, settings = "", below = ""] = match;
  const at = text.indexOf("\n") + 1;
  return {
    open: text.slice(0, at),
    doc: parseDocument(settings.replaceAll("\r\n", "\n")),
    close: text.slice(at + settings.length, text.length - below.length),
    below,
    // Without the empty lines around it, which aren't what's typed.
    instructions: below.replaceAll("\r\n", "\n").replace(/^\n+/, "").replace(/\n$/, ""),
  };
}

/** The list at `key`, made if it isn't there. */
function listAt(doc: Document, key: string): YAMLSeq {
  if (!isSeq(doc.get(key, true))) {
    const list = doc.createNode([]) as YAMLSeq;
    list.flow = true;
    doc.set(key, list);
  }
  return doc.get(key, true) as YAMLSeq;
}

/** Keeps the items that stay as they're written, and quotes new ones as the first is. */
function setList(doc: Document, list: YAMLSeq, values: string[]): void {
  const were = list.items.filter((item) => isScalar(item));
  list.items = values.map((value) => {
    const was = were.find((item) => item.value === value);
    if (was) return was;
    const item = doc.createNode(value) as Scalar;
    if (were[0]?.type) item.type = were[0].type;
    return item;
  });
}

const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
