# Formas SVG derivadas de los iconos originales

Set de **siluetas SVG limpias** (viewBox `24×24`, `currentColor`) construidas con la geometría de los logos oficiales de Antigravity, Gemini, Claude y OpenAI. No son los logos completos con filtros, máscaras o fondos: son formas monocromas listas para UI/TUI.

| Símbolo | Archivo | Forma derivada de |
| --- | --- | --- |
| `antigravity` | `antigravity.svg` | Arco oficial de Antigravity (`antigravity.google/favicon.svg`) |
| `gemini` | `gemini.svg` | Chispa oficial de Google Gemini 2025 |
| `claude` | `claude.svg` | Estrella oficial de Claude (`antigravity.google/assets/image/icons/models/claude.svg`) |
| `openai` | `openai.svg` | Blossom oficial de OpenAI (`openai.com/favicon.svg`) |

`originales/` conserva los archivos completos oficiales usados como referencia (solo para consulta/regeneración). `custom/` conserva el set anterior de iconos propios.

## Archivos por modelo

Antigravity usa el icono de proveedor para todos los modelos de una familia; cada archivo de modelo aplica esa misma forma original simplificada:

- **Gemini** → `gemini-helium.svg`, `gemini-hydrogen.svg`, `gemini-neon.svg`, `gemini-carbon.svg`, `gemini-argon.svg`, `gemini-flash.svg`, `gemini-flash-lite.svg`, `gemini-pro.svg`, `gemini-image.svg`, `orchestrator.svg` (planner por defecto Gemini).
- **Claude** → `claude-opus.svg`, `claude-sonnet.svg`.
- **GPT / GPT-OSS** → `gpt.svg`, `gpt-oss.svg` (forma de OpenAI).

## Uso

Sprite (símbolos canónicos `antigravity`, `gemini`, `claude`, `openai`):

```html
<svg width="24" height="24" aria-hidden="true">
  <use href="assets/icons/sprite.svg#gemini"></use>
</svg>
```

Archivo individual:

```html
<img src="assets/icons/gemini-helium.svg" width="24" height="24" alt="" />
```

Todos los SVG usan `fill="currentColor"`, por lo que toman el color del texto del contenedor y funcionan en tema claro u oscuro. `preview.html` muestra los símbolos y el mapeo de modelos; `manifest.json` contiene `sources`, `symbols`, `modelFiles` y `modelMap`.

Los logotipos originales son marcas de sus respectivos propietarios.
