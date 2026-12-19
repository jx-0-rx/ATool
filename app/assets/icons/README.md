# SVG shapes derived from the original icons

A set of **clean SVG silhouettes** (viewBox `24×24`, `currentColor`) built from the geometry of the official Antigravity, Gemini, Claude, and OpenAI logos. These are not the full logos with filters, masks, or backgrounds: they are monochrome shapes ready for UI/TUI.

| Symbol | File | Shape derived from |
| --- | --- | --- |
| `antigravity` | `antigravity.svg` | Official Antigravity arch (`antigravity.google/favicon.svg`) |
| `gemini` | `gemini.svg` | Official Google Gemini 2025 spark |
| `claude` | `claude.svg` | Official Claude star (`antigravity.google/assets/image/icons/models/claude.svg`) |
| `openai` | `openai.svg` | Official OpenAI blossom (`openai.com/favicon.svg`) |

`originales/` keeps the complete official files used as reference (for consultation/regeneration only). `custom/` keeps the previous custom icon set.

## Files per model

Antigravity uses the provider icon for all models in a family; each model file applies that same simplified original shape:

- **Gemini** → `gemini-helium.svg`, `gemini-hydrogen.svg`, `gemini-neon.svg`, `gemini-carbon.svg`, `gemini-argon.svg`, `gemini-flash.svg`, `gemini-flash-lite.svg`, `gemini-pro.svg`, `gemini-image.svg`, `orchestrator.svg` (default Gemini planner).
- **Claude** → `claude-opus.svg`, `claude-sonnet.svg`.
- **GPT / GPT-OSS** → `gpt.svg`, `gpt-oss.svg` (OpenAI shape).

## Usage

Sprite (canonical symbols `antigravity`, `gemini`, `claude`, `openai`):

```html
<svg width="24" height="24" aria-hidden="true">
  <use href="assets/icons/sprite.svg#gemini"></use>
</svg>
```

Individual file:

```html
<img src="assets/icons/gemini-helium.svg" width="24" height="24" alt="" />
```

All SVGs use `fill="currentColor"`, so they take the container's text color and work in light or dark themes. `preview.html` shows the symbols and the model mapping; `manifest.json` contains `sources`, `symbols`, `modelFiles`, and `modelMap`.

The original logos are trademarks of their respective owners.
