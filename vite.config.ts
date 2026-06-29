import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import path from "node:path";

const INPUT = process.env.INPUT ?? "mcp-app.html";
const isDevelopment = process.env.NODE_ENV === "development";

export default defineConfig({
  root: "app",
  plugins: [react(), viteSingleFile()],
  build: {
    sourcemap: isDevelopment ? "inline" : undefined,
    cssMinify: !isDevelopment,
    minify: !isDevelopment,
    rollupOptions: {
      input: path.resolve(process.cwd(), "app", INPUT),
    },
    outDir: path.resolve(process.cwd(), "dist"),
    emptyOutDir: false,
  },
});
