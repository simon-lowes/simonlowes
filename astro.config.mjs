import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import { AstroPWAIntegration as AstroPWA } from "@vite-pwa/astro";

export default defineConfig({
  site: "https://simonlowes.com",
  integrations: [
    mdx(),
    sitemap(),
    AstroPWA({
      registerType: "autoUpdate",
      // Visitors download the app's icons only when they install it
      includeManifestIcons: false,
      manifest: {
        name: "Simon Lowes - Musician",
        short_name: "Simon Lowes",
        description: "Discover and listen to the music of Simon Lowes",
        theme_color: "#0f0f0f",
        background_color: "#0f0f0f",
        display: "standalone",
        // Made by scripts/make-icons.mjs
        icons: [
          { src: "/favicons/face-192.png", sizes: "192x192", type: "image/png" },
          { src: "/favicons/face-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/favicons/face-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      generateSW: {
        navigateFallback: "/404",
        globPatterns: ["**/*.{css,js,html,svg,png,webp,ico,woff2}"],
        // Audio is streamed on demand, and the sky fetches only what it needs: never precached.
        // The large icons are only for installing the site as an app
        globIgnores: ["**/audio/**", "**/sky/**", "**/favicons/*-512.png"],
      },
    }),
  ],
});
