'use strict';

// Preload for the embedded Toonflow workbench view. Runs before Toonflow's
// own scripts on every page load and marks the document so the small CSS
// shim injected by the main process can scope embed-only tweaks. The official
// Toonflow UI (home, projects, assets, plugin market, TrumanMap previs) stays
// fully visible and interactive inside MuseDeck.
function markEmbedded() {
  try {
    if (document.documentElement) {
      document.documentElement.classList.add('musedeck-toonflow-embedded');
    }
  } catch {
    // DOM not ready yet: DOMContentLoaded below retries.
  }
}

markEmbedded();
try {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', markEmbedded, { once: true });
  }
} catch {
  // ignore
}
