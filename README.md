# Mermaid Export

Requires Obsidian 1.15 or later. Open a rendered Mermaid diagram in Reading view or Live Preview.

- **Desktop** — Right-click the diagram, choose **Export Mermaid as SVG** or **Export Mermaid as PNG**, then pick a destination in the Save dialog.
- **Mobile** — Press and hold the diagram, then lift your finger. Choose **Export Mermaid as SVG** or **Export Mermaid as PNG**. The file goes to the vault’s configured attachment location, and Obsidian shows the saved path.

Both formats export the full diagram on a transparent background and preserve the active theme’s diagram colors. PNG exports use up to 2× the diagram’s natural resolution, with a size cap for large diagrams. Custom fonts depend on availability in the app opening an SVG.

For manual installation, copy `main.js`, `manifest.json`, and `styles.css` to `<vault>/.obsidian/plugins/mermaid-export/`. Enable **Mermaid Export** under **Settings → Community plugins**.
