import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3001,
    host: "0.0.0.0",
    strictPort: true,
    allowedHosts: ["3001-iy8phy94arfjcsv6c1gef-bf16b134.sg1.manus.computer"],
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
  preview: { port: 3001, host: "127.0.0.1", strictPort: true },
});
