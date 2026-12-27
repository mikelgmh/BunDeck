import type { ElectrobunConfig } from "electrobun";

export default {
  app: {
    name: "BunDeck",
    identifier: "dev.bundeck.app",
    version: "1.5.0",
  },
  runtime: {
    exitOnLastWindowClosed: false,
  },
  release: {
    // Artifacts are published to GitHub Releases; the Updater downloads them from /latest/download
    baseUrl: "https://github.com/mikelgmh/BunDeck/releases/latest/download",
  },
  build: {
    bun: {
      entrypoint: "src/bun/index.ts",
    },
    views: {
      mainview: {
        entrypoint: "src/electrobun/view.ts",
      },
    },
    mac: {
      icons: "icon.ico",
    },
    win: {
      icon: "icon.ico",
    },
    linux: {
      icon: "assets/bundeck-512.png",
    },
    // Astro already generates web/dist; we copy it to the view for offline mode
    // In hybrid mode the window loads http://localhost:3002, but we keep a copy in case LAN fails
    copy: {
      "web/dist": "views/mainview",
    },
    watch: ["web/dist"],
  },
  scripts: {
    // Prebuild builds web if dist does not exist
    preBuild: "./scripts/electrobun-prebuild.ts",
  },
} satisfies ElectrobunConfig;
