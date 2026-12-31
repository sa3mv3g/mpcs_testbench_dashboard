/* icons.js — Offline inline SVG icon sprite + helpers (ADR 0004 / plans/ui-design-system-plan.md §3.2)
 * Zero-dependency, zero-network. Injects a hidden <svg> <symbol> sprite once and exposes
 * window.UiIcons.iconHtml(name, opts) and window.UiIcons.createIcon(name, opts).
 * Stroke grammar: viewBox 0 0 24 24, fill none, stroke currentColor, stroke-width 2, round caps/joins. */
(function () {
  "use strict";

  const SPRITE_ID = "mpcs-icon-sprite";
  const STROKE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

  const SYMBOLS = {
    "icon-info": `<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>`,
    "icon-alert-triangle": `<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>`,
    "icon-lock": `<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>`,
    "icon-edit": `<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>`,
    "icon-settings": `<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>`,
    "icon-record-dot": `<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>`,
    "icon-stop": `<rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor" stroke="none"/>`,
    "icon-file-spreadsheet": `<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/><line x1="12" y1="11" x2="12" y2="19"/>`,
    "icon-link": `<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>`,
    "icon-unlink": `<path d="M18.84 12.25l1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M5.17 11.75l-1.71 1.71a5 5 0 0 0 7.07 7.07l1.71-1.71"/><line x1="8" y1="2" x2="8" y2="5"/><line x1="2" y1="8" x2="5" y2="8"/><line x1="16" y1="19" x2="16" y2="22"/><line x1="19" y1="16" x2="22" y2="16"/>`,
    "icon-zap": `<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>`,
    "icon-chevron-down": `<polyline points="6 9 12 15 18 9"/>`,
    "icon-dot": `<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>`,
    "icon-folder-open": `<path d="M6 14l1.5-2.5A2 2 0 0 1 9.21 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2"/>`,
    "icon-play": `<polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/>`,
    "icon-pause": `<rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none"/>`,
    "icon-clock": `<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>`,
    "icon-refresh": `<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>`,
    "icon-save": `<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>`,
    "icon-x": `<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>`,
    "icon-plus": `<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>`,
    "icon-upload": `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>`,
    "icon-send": `<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>`,
    "icon-download": `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>`,
    "icon-check": `<polyline points="20 6 9 17 4 12"/>`,
    "icon-trash": `<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4h6v2"/>`
  };

  function buildSpriteMarkup() {
    const symbols = Object.keys(SYMBOLS)
      .map((id) => `<symbol id="${id}" viewBox="0 0 24 24">${SYMBOLS[id]}</symbol>`)
      .join("");
    return `<svg id="${SPRITE_ID}" aria-hidden="true" focusable="false" style="display:none" ${STROKE}><defs>${symbols}</defs></svg>`;
  }

  function injectSprite() {
    if (document.getElementById(SPRITE_ID)) return;
    const wrap = document.createElement("div");
    wrap.innerHTML = buildSpriteMarkup();
    const sprite = wrap.firstElementChild;
    document.body.insertBefore(sprite, document.body.firstChild);
  }

  function resolveName(name) {
    return name.startsWith("icon-") ? name : `icon-${name}`;
  }

  function iconHtml(name, opts = {}) {
    const size = opts.size ?? 14;
    const className = opts.className ? ` ${opts.className}` : "";
    return `<svg class="ui-icon${className}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#${resolveName(name)}"></use></svg>`;
  }

  function createIcon(name, opts = {}) {
    const size = opts.size ?? 14;
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", `ui-icon${opts.className ? ` ${opts.className}` : ""}`);
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(svgNS, "use");
    use.setAttribute("href", `#${resolveName(name)}`);
    svg.appendChild(use);
    return svg;
  }

  window.UiIcons = { iconHtml, createIcon, SYMBOLS };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", injectSprite);
  } else {
    injectSprite();
  }
})();
