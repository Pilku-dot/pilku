import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 2000,
    rollupOptions: { input: ["index.html", "example.html"] },
  },
  server: { fs: { allow: [".", "../fixtures"] } },
});
