import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: {
    watch: { ignored: ["**/.101/**", "**/desktop-dist/**", "**/test-results/**"] },
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${process.env.ONE01_DEMO_PLAYER_PORT ?? 4174}`,
        changeOrigin: true,
      },
    },
  },
});
