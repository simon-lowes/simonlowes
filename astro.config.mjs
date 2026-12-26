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
      manifest: {
        name: "Simon Lowes - Musician",
        short_name: "Simon Lowes",
        description: "Discover and listen to the music of Simon Lowes",
        theme_color: "#0f0f0f",
        background_color: "#0f0f0f",
        display: "standalone",
        icons: [
          {
            src: "/favicons/fav128.ico",
            sizes: "128x128",
            type: "image/x-icon",
          },
          {
            src: "/favicons/fav256.ico",
            sizes: "256x256",
            type: "image/x-icon",
          },
        ],
      },
      generateSW: {
        navigateFallback: "/404",
        globPatterns: ["**/*.{css,js,html,svg,png,webp,ico,woff2}"],
        // Audio is streamed on demand, and the sky fetches only what it needs: never precached
        globIgnores: ["**/audio/**", "**/sky/**"],
      },
    }),
  ],
});
