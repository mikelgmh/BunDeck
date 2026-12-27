// Electrobun view — when views://mainview/index.html is used (offline fallback)
// The real HTML comes from web/dist copied via electrobun.config.ts copy.
// This entrypoint only adds a helper for hybrid mode and does not interfere with Astro.
console.log("[electrobun-view] BunDeck view cargada, location:", window.location.href);

// If we are on views:// and the LAN daemon is available, we could offer an "Abrir en navegador" button
// but not redirect automatically, so as not to break offline.
document.addEventListener("DOMContentLoaded", () => {
  // No-op: the Astro app takes care of it
});
