// The page: React, built by Vite from web/ into dist/, which the board serves. While
// you work on it, `pnpm dev` runs this beside the board (see package.json): Vite serves
// the page with reloading and the brand's files from ../brand, and sends /api to the board.
import { readFile } from "node:fs/promises";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const board = `http://127.0.0.1:${process.env["TELOS_BOARD_PORT"] ?? 4380}`;
const brandDir = path.resolve(import.meta.dirname, "../brand");
const TYPES: Record<string, string> = { ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

/** /brand/ from the repo's brand folder, as the board serves it, so the page looks right without the board. */
function brand(): Plugin {
  return {
    name: "telos-brand",
    configureServer(server) {
      server.middlewares.use("/brand", (req, res, next) => {
        const file = path.resolve(brandDir, `.${decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)}`);
        if (!file.startsWith(brandDir + path.sep)) return next();
        readFile(file).then(
          (content) => {
            res.setHeader("content-type", TYPES[path.extname(file)] ?? "application/octet-stream");
            res.end(content);
          },
          () => next(),
        );
      });
    },
  };
}

export default defineConfig({
  root: "web",
  plugins: [react(), brand()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 4381,
    strictPort: true,
    proxy: {
      "/api": {
        target: board,
        changeOrigin: true,
        // The board takes changes only from its own page, so the page's origin is given as the board's.
        configure: (proxy) =>
          proxy.on("proxyReq", (req) => {
            if (req.getHeader("origin") !== undefined) req.setHeader("origin", board);
          }),
      },
    },
  },
});
