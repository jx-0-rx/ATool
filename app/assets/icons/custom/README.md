# SVG symbols — Antigravity and models

Monochrome icon set (24×24, `currentColor`) for the **Antigravity** provider and the model families in its catalog.

## Files

- `sprite.svg`: sprite with all the `<symbol id="...">` elements.
- `<id>.svg`: each symbol as a standalone file.
- `manifest.json`: list of symbols and mapping of catalog model IDs to each symbol.
- `preview.html`: preview in light and dark themes (open in a browser).

## Usage

With the sprite (recommended for UI/web/TUI):

```html
<svg width="20" height="20" aria-hidden="true">
  <use href="assets/icons/custom/sprite.svg#gemini-helium"></use>
</svg>
```

The icons use `currentColor`, so they take the container's text color:

```css
.icon { width: 1.25em; height: 1.25em; color: currentColor; }
```

As an individual file:

```html
<img src="assets/icons/custom/gemini-hydrogen.svg" width="20" height="20" alt="" />
```

Or by injecting the SVG content into the DOM to inherit `currentColor`.

## Symbols

| ID | Use |
| --- | --- |
| `antigravity` | Antigravity brand/provider |
| `gemini` | Generic Gemini |
| `gemini-helium` | Gemini Helium |
| `gemini-hydrogen` | Gemini Hydrogen / Hydrogen Sonar |
| `gemini-neon` | Gemini Neon |
| `gemini-carbon` | Gemini Carbon |
| `gemini-argon` | Gemini Argon |
| `gemini-flash` | Gemini Flash (3.x / 3.8 / 3.7 / 3.6 / 3.5 / 3) |
| `gemini-flash-lite` | Gemini Flash Lite (3.5 / 3.1 / 2.5) |
| `gemini-pro` | Gemini Pro / 3.1 Pro |
| `gemini-image` | Gemini Image / Nano Banana |
| `orchestrator` | Orchestrator |
| `claude` | Generic Claude |
| `claude-opus` | Claude Opus 5.5 / 4.6 / 4.5 |
| `claude-sonnet` | Claude Sonnet 5.5 / 4.6 / 4.5 |
| `gpt` | GPT-5.x (5.5 / 5.6 Sol/Terra/Luna / 5.4 / 5.2) |
| `gpt-oss` | GPT-OSS 120B / 20B |

The exact mapping of catalog model IDs (including aliases such as `gemini-4-hydrogen-sonar`, `gemini-2.5-flash*`, or `gemini-pro-orchestrator-neon`) is in `manifest.json`.

## Visual design

- Uniform stroke (~1.6–1.9), rounded caps, and clean geometry for legibility at 16–24 px.
- **Antigravity**: signature monochrome arch based on Antigravity's public symbol.
- **Gemini Helium / Hydrogen / Argon**: atoms with 2, 1, and 3 orbits respectively.
- **Neon / Carbon**: neon tube with an N and a hexagonal carbon ring.
- **Flash / Flash Lite**: solid bolt vs. outlined bolt with a spark.
- **Pro / Image / Orchestrator**: faceted star, image frame with a glint, and hub with two nodes.
- **Claude**: 8-ray radial spark; Opus with 12 rays and a solid core; Sonnet with 6 rays and an open core.
- **GPT / GPT-OSS**: six-petal rosette and hexagon with `</>`.
- Third-party model symbols are custom geometric glyphs, not official logos.
