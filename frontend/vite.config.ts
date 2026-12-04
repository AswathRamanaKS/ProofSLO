import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development, API calls go to the FastAPI server on port 8000.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": (globalThis as any).process?.env?.API_URL ?? "http://localhost:8000" } },
});
