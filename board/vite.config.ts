// The page: React, built by Vite from web/ into dist/, which the board serves. While
// you work on it, `pnpm dev` serves it with reloading, the brand's files from ../brand,
// and starts the board too, for /api.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { connect } from "node:net";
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

/**
 * Starts the board beside Vite, so `pnpm dev` is one command, and stops it with Vite.
 * If one is running already, on its port, that one is used.
 */
function runBoard(): Plugin {
  return {
    name: "telos-board",
    async configureServer(server) {
      const port = Number(process.env["TELOS_BOARD_PORT"] ?? 4380);
      if (await listening(port)) return server.config.logger.info(`Using the board that's running on ${board}`);
      // Its own address sends you here, to the page you're working on.
      const devPage = `http://localhost:${server.config.server.port ?? 4381}`;
      const child = spawn(process.execPath, [path.resolve(import.meta.dirname, "src/main.ts")], { stdio: "inherit", env: { ...process.env, TELOS_BOARD_DEV_PAGE: devPage } });
      const stop = () => child.exitCode === null && child.kill();
      server.httpServer?.on("close", stop);
      process.on("exit", stop);
    },
  };
}

/** Whether something takes connections on this port. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.end(), resolve(true)));
    socket.once("error", () => resolve(false));
  });
}

export default defineConfig({
  root: "web",
  plugins: [react(), brand(), runBoard()],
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
