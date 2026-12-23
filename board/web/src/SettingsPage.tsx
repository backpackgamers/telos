// Settings for every project: the library, and whether this computer can run goals.
import type { ReactNode } from "react";
import { go } from "./router.ts";
import { Tabs } from "./ui.tsx";

export function SettingsPage({ tab, children }: { tab: "library" | "doctor"; children: ReactNode }) {
  return (
    <main className="page">
      <div className="page-inner">
        <h1>Settings</h1>
        <Tabs tabs={[["library", "Library"], ["doctor", "Doctor"]]} value={tab} onChange={(to) => go(to)} />
        {children}
      </div>
    </main>
  );
}
