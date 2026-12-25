/**
 * Main application entry point
 * Handles layout measurements, optical glass specular tracking, and
 * interactive sky instrument controls across Astro View Transitions.
 */

import { setViewportHeight, updateFixedElementHeights } from "./utils";

// =============================================
// Viewport & Layout Setup
// =============================================

setViewportHeight();

function updateLayoutMeasurements(): void {
  setViewportHeight();
  updateFixedElementHeights();
}

// =============================================
// Optical Glass Specular Tracking
// =============================================

let glassRafId: number | null = null;
let latestPointerX = 0;
let latestPointerY = 0;
let glassTrackingBound = false;

function paintGlassGlint(): void {
  glassRafId = null;
  const panels = document.querySelectorAll<HTMLElement>(".cosmic-glass");
  panels.forEach((panel) => {
    const rect = panel.getBoundingClientRect();
    const x = latestPointerX - rect.left;
    const y = latestPointerY - rect.top;
    panel.style.setProperty("--mx", `${Math.round(x)}px`);
    panel.style.setProperty("--my", `${Math.round(y)}px`);
  });
}

function initGlassGlint(): void {
  if (glassTrackingBound) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  if (reduced || coarse) return;

  glassTrackingBound = true;
  document.addEventListener(
    "pointermove",
    (e: PointerEvent) => {
      latestPointerX = e.clientX;
      latestPointerY = e.clientY;
      if (glassRafId === null) {
        glassRafId = requestAnimationFrame(paintGlassGlint);
      }
    },
    { passive: true }
  );
}

// =============================================
// Sky console (Shift & Pause)
// =============================================

interface CosmosStateDetail {
  formation?: string;
  paused?: boolean;
  /** False while the sky is only a still picture, with nothing to shift or pause */
  available?: boolean;
}

let lastCosmosState: CosmosStateDetail = {
  formation: "Lagoon Nebula",
  paused: false,
};
let cosmosListenerBound = false;

function renderCosmosControls(state: CosmosStateDetail): void {
  if (state.formation) {
    lastCosmosState.formation = state.formation;
    document.querySelectorAll<HTMLElement>("[data-cosmos-label]").forEach((el) => {
      el.textContent = state.formation!;
    });
  }
  if (typeof state.paused === "boolean") {
    lastCosmosState.paused = state.paused;
    document.querySelectorAll<HTMLButtonElement>("[data-cosmos-toggle]").forEach((btn) => {
      btn.textContent = state.paused ? "Resume sky" : "Pause sky";
      btn.setAttribute(
        "aria-label",
        state.paused ? "Resume animated starfield" : "Pause animated starfield"
      );
    });
  }
  if (typeof state.available === "boolean") {
    lastCosmosState.available = state.available;
    document
      .querySelectorAll<HTMLButtonElement>("[data-cosmos-shift], [data-cosmos-toggle]")
      .forEach((btn) => {
        btn.disabled = !state.available;
      });
  }
}

function initCosmosControls(): void {
  if (!cosmosListenerBound) {
    cosmosListenerBound = true;
    window.addEventListener("cosmos:state", (event: Event) => {
      const detail = (event as CustomEvent<CosmosStateDetail>).detail;
      if (detail) renderCosmosControls(detail);
    });
  }

  document.querySelectorAll<HTMLButtonElement>("[data-cosmos-shift]").forEach((btn) => {
    if (btn.dataset.cosmosBound === "true") return;
    btn.dataset.cosmosBound = "true";
    btn.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("cosmos:shift"));
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-cosmos-toggle]").forEach((btn) => {
    if (btn.dataset.cosmosBound === "true") return;
    btn.dataset.cosmosBound = "true";
    btn.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("cosmos:toggle-pause"));
    });
  });

  renderCosmosControls(lastCosmosState);
  window.dispatchEvent(new CustomEvent("cosmos:request-state"));
}

// =============================================
// Lifecycle Binding
// =============================================

function initPage(): void {
  updateLayoutMeasurements();
  initGlassGlint();
  initCosmosControls();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPage);
} else {
  initPage();
}

window.addEventListener("resize", updateLayoutMeasurements);

// View transitions replace the <html> attributes, inline style included, so the
// measured variables are gone after every navigation: measure again as soon as
// the new page is in (before it paints) and once its scripts have run.
document.addEventListener("astro:after-swap", updateLayoutMeasurements);
document.addEventListener("astro:page-load", initPage);
