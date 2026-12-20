// Routing by the URL's hash, so the server needn't know the page's routes, and a
// reload keeps your place.
import { useEffect, useState } from "react";

/** The hash's path, split: "#/p/1/g/2" is ["p", "1", "g", "2"]. */
export function useRoute(): string[] {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  return hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
}

/** A link's href to a route. */
export function href(...parts: string[]): string {
  return `#/${parts.map(encodeURIComponent).join("/")}`;
}

export function go(...parts: string[]): void {
  location.hash = href(...parts);
}

const LAST_PROJECT = "telos.board.project";

/** The project you looked at last, to open next time. */
export const lastProject = {
  get: (): string | null => localStorage.getItem(LAST_PROJECT),
  set: (id: string) => localStorage.setItem(LAST_PROJECT, id),
};
