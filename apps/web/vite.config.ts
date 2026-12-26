import process from "node:process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const MOCK_API_URL = "http://127.0.0.1:3100";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // The API accepts changes only from known addresses, so the port must not change.
    port: 5173,
    strictPort: true,
    proxy: { "/api": process.env.API_URL ?? MOCK_API_URL },
  },
});
