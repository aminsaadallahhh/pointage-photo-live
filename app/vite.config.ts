import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // supabase-js alone is ~400 kB; manager and admin screens are split into lazy chunks.
  build: { target: "es2022", sourcemap: true, chunkSizeWarningLimit: 600 },
  test: { environment: "node", include: ["tests/**/*.test.ts"] },
});
