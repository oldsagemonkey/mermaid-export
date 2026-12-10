"use strict";

const { Menu, Notice, Platform, Plugin } = require("obsidian");

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const STYLE_PROPERTIES = [
  "color", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width",
  "stroke-opacity", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit",
  "stroke-dasharray", "stroke-dashoffset", "stop-color", "stop-opacity",
  "flood-color", "flood-opacity", "lighting-color", "clip-path", "clip-rule",
  "mask", "filter", "marker-start", "marker-mid", "marker-end", "paint-order",
  "vector-effect", "opacity", "visibility", "display", "overflow",
  "font-family", "font-size", "font-style", "font-weight", "font-stretch",
  "font-variant", "font-feature-settings", "letter-spacing", "word-spacing",
  "text-anchor", "text-decoration", "dominant-baseline", "alignment-baseline",
  "baseline-shift", "white-space", "direction", "unicode-bidi", "writing-mode",
  "text-rendering", "shape-rendering", "image-rendering", "color-interpolation",
  "color-interpolation-filters"
];

function localReferences(value, document, ids) {
  // Chromium can serialize SVG paint references as absolute document URLs.
  return value.replace(/url\(\s*["']?([^)"']+)["']?\s*\)/g, (original, reference) => {
    if (reference.startsWith("#")) return original;
    try {
      const url = new URL(reference, document.baseURI);
      const id = decodeURIComponent(url.hash.slice(1));
      url.hash = "";
      const documentUrl = new URL(document.URL);
      documentUrl.hash = "";
      return url.href === documentUrl.href && ids.has(id) ? `url("#${id}")` : original;
    } catch {
      return original;
    }
  });
}

function snapshot(svg) {
  const document = svg.ownerDocument;
  const win = document.defaultView;
  const viewBox = svg.viewBox.baseVal;
  const width = viewBox.width || svg.width.baseVal.value;
  const height = viewBox.height || svg.height.baseVal.value;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("The diagram has no usable dimensions.");
  }

  const copy = svg.cloneNode(true);
  const sources = [svg, ...svg.querySelectorAll("*")];
  const targets = [copy, ...copy.querySelectorAll("*")];
  const ids = new Set(sources.map((element) => element.id).filter(Boolean));

  sources.forEach((element, index) => {
    const target = targets[index];
    if (["style", "script"].includes(element.localName)) {
      target.remove();
      return;
    }
    if (!target.style) return;
    const computed = win.getComputedStyle(element);
    for (const property of STYLE_PROPERTIES) {
      const value = computed.getPropertyValue(property);
      if (value) target.style.setProperty(property, localReferences(value, document, ids));
    }
    if (target.localName === "a") {
      // Keep the visible label while making the exported image inert.
      target.removeAttribute("href");
      target.removeAttributeNS(XLINK_NS, "href");
    }
  });

  const x = viewBox.width ? viewBox.x : 0;
  const y = viewBox.height ? viewBox.y : 0;
  copy.setAttribute("xmlns", SVG_NS);
  copy.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
  copy.setAttribute("width", String(width));
  copy.setAttribute("height", String(height));
  // Pele changes the root's dimensions and margins while zooming or panning.
  for (const property of [
    "width", "height", "max-width", "max-height", "min-width", "min-height",
    "margin", "margin-top", "margin-right", "margin-bottom", "margin-left", "cursor"
  ]) copy.style.removeProperty(property);
  copy.style.setProperty("background", "transparent");

  return { markup: new win.XMLSerializer().serializeToString(copy), width, height };
}

async function makePng(diagram, document, mobile) {
  const win = document.defaultView;
  const { markup, width, height } = diagram;
  const maxSide = mobile ? 4096 : 8192;
  const maxPixels = mobile ? 8000000 : 16000000;
  const scale = Math.min(2, maxSide / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  const image = new win.Image();
  const url = win.URL.createObjectURL(new win.Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Could not render the diagram as an image."));
      image.src = url;
    });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not allocate a canvas for the PNG.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Could not encode the PNG.");
    return await blob.arrayBuffer();
  } finally {
    win.URL.revokeObjectURL(url);
  }
}

function getDiagram(target) {
  const container = target?.closest?.(".mermaid");
  if (!container || target.closest(".pele-zoom, button")) return null;
  return container.querySelector("svg.pele") || container.querySelector("svg");
}

module.exports = class MermaidImageExport extends Plugin {
  onload() {
    this.pendingVaultSave = Promise.resolve();
    this.register(() => this.exportMenu?.hide());
    if (Platform.isMobile) {
      this.registerLongPress(window.document);
      return;
    }

    const windows = new Map();
    const attach = (win) => {
      if (windows.has(win)) return;
      const handleContextMenu = (event) => this.showExportMenu(event);
      win.document.addEventListener("contextmenu", handleContextMenu, true);
      windows.set(win, () => win.document.removeEventListener("contextmenu", handleContextMenu, true));
    };
    attach(window);
    this.app.workspace.iterateAllLeaves((leaf) => {
      const win = leaf.view.containerEl.ownerDocument.defaultView;
      if (win) attach(win);
    });
    this.registerEvent(this.app.workspace.on("window-open", (_workspaceWindow, win) => attach(win)));
    this.registerEvent(this.app.workspace.on("window-close", (_workspaceWindow, win) => {
      windows.get(win)?.();
      windows.delete(win);
    }));
    this.register(() => {
      for (const detach of windows.values()) detach();
      windows.clear();
    });
  }

  registerLongPress(document) {
    let press;
    const capture = { capture: true, passive: true };
    this.registerDomEvent(document, "touchstart", (event) => {
      const svg = event.touches.length === 1 && getDiagram(event.target);
      const touch = event.touches[0];
      press = svg ? { svg, touch, startedAt: event.timeStamp } : undefined;
    }, capture);
    this.registerDomEvent(document, "touchmove", (event) => {
      if (!press) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 ||
          Math.hypot(touch.clientX - press.touch.clientX, touch.clientY - press.touch.clientY) > 12) {
        press = undefined;
      }
    }, capture);
    this.registerDomEvent(document, "touchcancel", () => { press = undefined; }, capture);
    this.registerDomEvent(document, "touchend", (event) => {
      const held = press;
      press = undefined;
      if (!held || event.timeStamp - held.startedAt < 500 || !held.svg.isConnected) return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === held.touch.identifier);
      if (!touch || Math.hypot(touch.clientX - held.touch.clientX, touch.clientY - held.touch.clientY) > 12) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.openExportMenu(held.svg, { x: touch.clientX, y: touch.clientY });
    }, { capture: true, passive: false });
    this.registerDomEvent(document, "contextmenu", (event) => {
      if (press && getDiagram(event.target) === press.svg) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      this.showExportMenu(event);
    }, true);
  }

  showExportMenu(event) {
    const svg = getDiagram(event.target);
    if (!svg) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.openExportMenu(svg, { x: event.clientX, y: event.clientY });
  }

  openExportMenu(svg, position) {
    this.exportMenu?.hide();
    const menu = new Menu();
    this.exportMenu = menu;
    menu.onHide(() => {
      if (this.exportMenu === menu) this.exportMenu = undefined;
    });
    menu.addItem((item) => item.setTitle("Export Mermaid as SVG").setIcon("image")
      .onClick(() => this.saveDiagram(svg, "svg")));
    menu.addItem((item) => item.setTitle("Export Mermaid as PNG").setIcon("image")
      .onClick(() => this.saveDiagram(svg, "png")));
    menu.showAtPosition(position, svg.ownerDocument);
  }

  async saveDiagram(svg, format) {
    try {
      const document = svg.ownerDocument;
      const win = document.defaultView;
      const diagram = snapshot(svg);
      const title = svg.querySelector(":scope > title")?.textContent?.trim();
      const note = this.app.workspace.getActiveFile();
      const name = (title || (note ? `${note.basename} - Mermaid` : "Mermaid diagram"))
        .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-").slice(0, 150).replace(/^[. ]+|[. ]+$/g, "");
      const filename = `${name || "Mermaid diagram"}.${format}`;
      if (Platform.isMobile) {
        const data = format === "svg" ? diagram.markup : await makePng(diagram, document, true);
        const path = await this.saveToVault(filename, note?.path, data);
        new Notice(`Saved to ${path}`);
        return;
      }

      const result = await win.electron.remote.dialog.showSaveDialog(win.electronWindow, {
        title: `Export Mermaid as ${format.toUpperCase()}`,
        defaultPath: filename,
        filters: [{ name: format === "svg" ? "SVG image" : "PNG image", extensions: [format] }]
      });
      if (result.canceled || !result.filePath) return;
      const data = format === "svg" ? diagram.markup : new Uint8Array(await makePng(diagram, document, false));
      const { writeFile } = require("node:fs/promises");
      await writeFile(result.filePath, data);
      new Notice(`Mermaid diagram saved as ${format.toUpperCase()}.`);
    } catch (error) {
      new Notice(`Mermaid export failed. ${error.message || error}`, 8000);
      console.error("Mermaid Image Export", error);
    }
  }

  async saveToVault(filename, sourcePath, data) {
    const save = this.pendingVaultSave.then(async () => {
      const { fileManager, vault } = this.app;
      const path = await fileManager.getAvailablePathForAttachment(filename, sourcePath);
      const file = typeof data === "string" ? await vault.create(path, data) : await vault.createBinary(path, data);
      return file.path;
    });
    // Allocate names one at a time so simultaneous exports cannot choose the same path.
    this.pendingVaultSave = save.catch(() => {});
    return await save;
  }
};
