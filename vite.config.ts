import { mapFile } from "./map-file.ts";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [mapFile()],
  // Relative paths, so the build runs from any folder (GitHub Pages serves it
  // from /city-driving/).
  base: "./",
  server: { port: 5180 },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        // Rapier's wasm is inlined as base64 by the -compat build; keeping it in
        // its own chunk means the three.js chunk stays cacheable across physics
        // upgrades and vice versa. Rolldown requires the function form.
        manualChunks(id: string) {
          if (id.includes("rapier3d")) return "rapier";
          if (id.includes("node_modules/three")) return "three";
          return undefined;
        },
      },
    },
  },
});
