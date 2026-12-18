import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const seedLat = env.VITE_SEED_CENTER_LAT || "12.9716";
  const seedLng = env.VITE_SEED_CENTER_LNG || "77.5946";

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["favicon.svg", "apple-touch-icon.png"],
        manifest: {
          name: "Blanket Run",
          short_name: "BlanketRun",
          description: "The dispatcher that heals itself.",
          theme_color: "#1f5f8b",
          background_color: "#f7f4ef",
          display: "standalone",
          start_url: "/",
          icons: [
            { src: "/pwa-192.png", sizes: "192x192", type: "image/png" },
            { src: "/pwa-512.png", sizes: "512x512", type: "image/png" },
          ],
        },
      }),
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "src"),
        "@shared": path.resolve(__dirname, "../shared"),
        // shared/contract.ts imports zod; resolve from web/node_modules when bundling /shared.
        zod: path.resolve(__dirname, "node_modules/zod"),
      },
    },
    // shared/fixtures.ts reads process.env.SEED_CENTER_LAT/LNG (Node-style).
    // Define them for browser builds without editing /shared.
    define: {
      "process.env.SEED_CENTER_LAT": JSON.stringify(seedLat),
      "process.env.SEED_CENTER_LNG": JSON.stringify(seedLng),
      "process.env": JSON.stringify({
        SEED_CENTER_LAT: seedLat,
        SEED_CENTER_LNG: seedLng,
      }),
    },
    server: {
      fs: {
        allow: [path.resolve(__dirname, "..")],
      },
    },
  };
});
