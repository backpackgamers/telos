import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MIGRATIONS, Store } from "./store.ts";

let root: string;
const file = () => path.join(root, "board.db");
const backups = () => readdirSync(path.join(root, "backups")).sort();
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "telos-store-"))));
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

/** A database as a board that had only the first `version` migrations left it. */
function old(version: number, fill = "") {
  const db = new DatabaseSync(file());
  for (const sql of MIGRATIONS.slice(0, version)) db.exec(sql);
  db.exec(`${fill}; PRAGMA user_version = ${version}`);
  db.close();
}
const versionOf = (db: string) => {
  const opened = new DatabaseSync(db, { readOnly: true });
  const version = (opened.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  opened.close();
  return version;
};

it("upgrades an old database, and keeps a copy of it as it was", () => {
  old(1, "INSERT INTO goals (id, name, goal_dir, goal_text, created_at) VALUES ('1', 'first', '/', 'x', 'now')");
  new Store(file()).close();
  expect(versionOf(file())).toBe(MIGRATIONS.length);
  expect(backups()).toEqual([expect.stringMatching(/^board-\d{8}-\d{9}-v1\.db$/)]);
  const copy = path.join(root, "backups", backups()[0]!);
  expect(versionOf(copy)).toBe(1);
  const db = new DatabaseSync(copy, { readOnly: true });
  expect(db.prepare("SELECT name FROM goals").all()).toEqual([{ name: "first" }]);
  db.close();
  // Nothing to upgrade, so no copy.
  new Store(file()).close();
  expect(backups()).toHaveLength(1);
});

it("keeps where a goal is put after it has started", () => {
  old(2, "INSERT INTO projects (id, name, folder, yaml, created_at) VALUES ('p', 'app', '/', '', 'now'); INSERT INTO goals (id, project_id, title, objective, roles, position, created_at, outcome) VALUES ('g', 'p', 'First', 'x', '{}', 1, 'now', '{\"status\":\"failed\"}')");
  const store = new Store(file());
  try {
    expect(store.goal("g")).not.toHaveProperty("place");
    store.setPlace("g", "complete");
    expect(store.goal("g")).toMatchObject({ place: "complete", outcome: { status: "failed" } });
    store.setPlace("g", undefined);
    expect(store.goal("g")).not.toHaveProperty("place");
  } finally {
    store.close();
  }
});

it("makes no copy of a new one, and keeps only the last three", () => {
  new Store(file()).close();
  expect(readdirSync(root)).not.toContain("backups");
  rmSync(file());
  mkdirSync(path.join(root, "backups"));
  const earlier = ["board-20260101-000000000-v1.db", "board-20260102-000000000-v1.db", "board-20260103-000000000-v1.db"];
  for (const name of [...earlier, "mine.db"]) writeFileSync(path.join(root, "backups", name), "");
  old(1);
  new Store(file()).close();
  expect(backups()).toEqual([earlier[1], earlier[2], expect.stringMatching(/^board-.*-v1\.db$/), "mine.db"]);
});

it("won't open one from a newer board, and says where the copies are", () => {
  old(1);
  const db = new DatabaseSync(file());
  db.exec("PRAGMA user_version = 99");
  db.close();
  expect(() => new Store(file())).toThrow(/newer board \(version 99\); update telos.*backups/);
});

it("finds goals by their words, from an old database too, as they change", () => {
  old(
    2,
    `INSERT INTO projects (id, name, folder, yaml, created_at) VALUES ('p', 'app', '/', '', '2026-01-01'), ('q', 'other', '/', '', '2026-01-01');
     INSERT INTO goals (id, project_id, title, objective, roles, position, created_at, outcome) VALUES
       ('a', 'p', 'Fix invoices', 'The café total is wrong in invoices_v2.', '{}', 1, '2026-01-01', '{"status":"passed","summary":"Rounded each line."}'),
       ('b', 'q', 'Send email', 'When an invoice is issued.', '{}', 2, '2026-01-02', NULL)`,
  );
  const store = new Store(file());
  const found = (words: string, projectId?: string) => store.search(words, { limit: 10, ...(projectId && { projectId }) }).map((f) => f.row.id);
  try {
    expect(found("invoice")).toEqual(["a", "b"]); // in a title is better
    expect(found("INVOICE", "q")).toEqual(["b"]);
    expect(found("cafe invoices_v2")).toEqual(["a"]);
    expect(found("rounded")).toEqual(["a"]);
    expect(found("invoice nothing")).toEqual([]);
    for (const odd of ['"', "- *", 'NOT (', "", 'title:x"']) expect(found(odd)).toEqual([]);
    expect(store.search("total", { limit: 1 })[0]).toMatchObject({ title: [{ text: "Fix invoices" }], text: [{ text: "The café " }, { text: "total", match: true }, { text: " is wrong in invoices_v2." }] });

    store.updateChoices("b", { title: "Send a letter" });
    expect([found("email"), found("letter")]).toEqual([[], ["b"]]);
    store.setOutcome("b", { status: "failed", message: "No printer" });
    expect(found("printer")).toEqual(["b"]);
    store.setOutcome("b", undefined);
    expect(found("printer")).toEqual([]);
    store.deleteGoal("a");
    store.deleteProject("q");
    expect(found("invoice")).toEqual([]);
  } finally {
    store.close();
  }
});
