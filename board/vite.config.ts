// The page: React, built by Vite from web/ into dist/, which the board serves. While
// you work on it, `pnpm dev` runs this beside the board (see package.json): Vite serves
// the page with reloading, and sends /api to the board.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const board = `http://127.0.0.1:${process.env["TELOS_BOARD_PORT"] ?? 4380}`;

export default defineConfig({
  root: "web",
  plugins: [react()],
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
