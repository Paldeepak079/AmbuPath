import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  build: {
    chunkSizeWarningLimit: 1300,
    rollupOptions: { output: { manualChunks: { map: ["maplibre-gl"] } } },
  },
});
