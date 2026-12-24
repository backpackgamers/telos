// Claude Code runs this before each WebFetch by an agent limited to some sites
// (its arguments). Needed because the CLI fetches some documentation sites
// whatever the agent's rules say. Exit code 2 blocks the fetch.
import { readFileSync } from "node:fs";

try {
  const sites = process.argv.slice(2);
  const call = JSON.parse(readFileSync(0, "utf8")) as { tool_input: { url: string } };
  const url = call.tool_input.url;
  // Without a scheme, Claude Code takes it as https.
  const host = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  const listed = sites.some((site) => (site.startsWith("*.") ? host.endsWith(site.slice(1)) : host === site));
  if (!listed) throw new Error(`${host} isn't one of the sites this agent may fetch: ${sites.join(", ")}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
