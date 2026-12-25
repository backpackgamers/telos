// Settings for every project: the library's agents and loops, the board's own, and whether this computer can run goals.
import type { ReactNode } from "react";
import { go } from "./router.ts";
import { Tabs } from "./ui.tsx";

export type SettingsTab = "agents" | "loops" | "general" | "doctor";

export function SettingsPage({ tab, children }: { tab: SettingsTab; children: ReactNode }) {
  return (
    <main className="page">
      <div className="page-inner">
        <h1>Settings</h1>
        <Tabs tabs={[["agents", "Agents"], ["loops", "Loops"], ["general", "General"], ["doctor", "Doctor"]]} value={tab} onChange={(to) => (to === "doctor" || to === "general" ? go(to) : go("library", to))} />
        {children}
      </div>
    </main>
  );
}
