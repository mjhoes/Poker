import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import type { Plugin } from "vite";
import { execFileSync } from "node:child_process";

/*
 * Which build is running, shown at the bottom of every screen so a Home Screen install can be checked against what's
 * merged (a cached service worker or an unpublished deployment both look like "the fix didn't work").
 */
function gitCommit() {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return dirty ? `${sha}+changes` : sha;
  } catch { return "unknown"; } // No git in the build environment.
}

/*
 * Content-Security-Policy for the deployed app (Tech Spec §7.1): only this site's own scripts, and network calls only to
 * this site and the two AI providers, to limit the damage any injected script could do to a stored API key. Build only:
 * the dev server needs Vite's websocket and inline client.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // React style attributes
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' https://api.anthropic.com https://api.openai.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");
const contentSecurityPolicy: Plugin = {
  name: "content-security-policy",
  apply: "build",
  transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" }],
};

export default defineConfig(({ command }) => ({
  define: {
    __BUILD_COMMIT__: JSON.stringify(gitCommit()),
    __BUILD_TIME__: JSON.stringify(command === "build" ? new Date().toISOString() : ""),
  },
  plugins: [
    react(),
    contentSecurityPolicy,
    VitePWA({
      // A new version waits for the player's tap, or for the next full launch: src/updates.ts registers and asks.
      registerType: "prompt",
      injectRegister: null,
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      workbox: {
        clientsClaim: true, // the first visit's page is served offline without a reload
        // Fonts are part of the app shell: precache them so the interface looks the same offline.
        // So are the built-in tables' strategy charts (about 15 KB each), for the rule after a miss.
        globPatterns: ["**/*.{js,css,html,svg,woff2}", "analyses/*.charts.json"],
        // The AI SDKs load on first use and need the network anyway; don't make every install download them. The same goes
        // for the HEIC decoder (3 MB, only for HEIC photos on browsers that can't open them, which are read online).
        globIgnores: ["**/assets/anthropic-*.js", "**/assets/openai-*.js", "**/assets/heic-to-*.js"],
        // Open-source notices, license texts and source archives are files, not app pages: never answer them with the app.
        navigateFallbackDenylist: [/^\/licenses\//],
        runtimeCaching: [
          {
            urlPattern: /\/analyses\/manifest\.json$/,
            handler: "NetworkFirst",
            options: { cacheName: "perfect-draw-manifest-v4", networkTimeoutSeconds: 3, cacheableResponse: { statuses: [200] } },
          },
          {
            urlPattern: /\/analyses\/[a-f0-9]{64}\.bin$/,
            handler: "CacheFirst",
            options: { cacheName: "perfect-draw-analyses-v4", cacheableResponse: { statuses: [200] }, expiration: { maxEntries: 8 } },
          },
        ],
      },
      manifest: {
        name: "Perfect Draw",
        short_name: "Perfect Draw",
        description: "Practice perfect video poker against any pay table.",
        theme_color: "#174d3e",
        background_color: "#f1f0e8",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
    }),
  ],
  server: {
    host: "0.0.0.0",
    port: 5000,
    strictPort: true,
    allowedHosts: true,
  },
  preview: {
    host: "0.0.0.0",
    port: 5000,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
}));
