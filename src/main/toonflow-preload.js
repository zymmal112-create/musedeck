'use strict';

// Preload for the embedded Toonflow workbench view. Runs before Toonflow's
// own scripts on every page load and marks the document so the CSS injected
// by the main process keeps Toonflow's marketing home hidden until MuseDeck
// opens a project canvas directly (or the user exits a project later).
function markAwaitingProject() {
  try {
    if (document.documentElement) {
      document.documentElement.classList.add('musedeck-awaiting-project');
    }
  } catch {
    // DOM not ready yet: DOMContentLoaded below retries.
  }
}

markAwaitingProject();
try {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', markAwaitingProject, { once: true });
  }
} catch {
  // ignore
}
