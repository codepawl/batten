import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import solidPlugin from "vite-plugin-solid";

export default defineConfig({
  plugins: [solidPlugin(), tailwindcss()],
  worker: {
    format: "es",
  },
  build: {
    target: "esnext",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/katex")) {
            return "vendor-katex";
          }
          if (id.includes("node_modules/@tanstack/solid-virtual")) {
            return "vendor-virtual";
          }
          if (id.includes("node_modules/solid-js")) {
            return "vendor-solid";
          }
          if (id.includes("packages/protocol/")) {
            return "vendor-protocol";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4710",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:4710",
        ws: true,
      },
    },
  },
});
