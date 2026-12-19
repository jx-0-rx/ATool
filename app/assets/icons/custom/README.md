# Símbolos SVG — Antigravity y modelos

Set de iconos monocromos (24×24, `currentColor`) para el proveedor **Antigravity** y las familias de modelos de su catálogo.

## Archivos

- `sprite.svg`: sprite con todos los `<symbol id="...">`.
- `<id>.svg`: cada símbolo como archivo independiente.
- `manifest.json`: lista de símbolos y mapeo de IDs de modelo del catálogo a cada símbolo.
- `preview.html`: vista previa en tema claro y oscuro (abrir en el navegador).

## Uso

Con el sprite (recomendado para UI/web/TUI):

```html
<svg width="20" height="20" aria-hidden="true">
  <use href="assets/icons/custom/sprite.svg#gemini-helium"></use>
</svg>
```

Los iconos usan `currentColor`, así que toman el color del texto del contenedor:

```css
.icon { width: 1.25em; height: 1.25em; color: currentColor; }
```

Como archivo individual:

```html
<img src="assets/icons/custom/gemini-hydrogen.svg" width="20" height="20" alt="" />
```

O inyectando el contenido SVG dentro del DOM para heredar `currentColor`.

## Símbolos

| ID | Uso |
| --- | --- |
| `antigravity` | Marca/proveedor Antigravity |
| `gemini` | Gemini genérico |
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
| `claude` | Claude genérico |
| `claude-opus` | Claude Opus 5.5 / 4.6 / 4.5 |
| `claude-sonnet` | Claude Sonnet 5.5 / 4.6 / 4.5 |
| `gpt` | GPT-5.x (5.5 / 5.6 Sol/Terra/Luna / 5.4 / 5.2) |
| `gpt-oss` | GPT-OSS 120B / 20B |

El mapeo exacto de IDs de modelo del catálogo (incluidos alias como `gemini-4-hydrogen-sonar`, `gemini-2.5-flash*` o `gemini-pro-orchestrator-neon`) está en `manifest.json`.

## Criterio visual

- Trazo uniforme (~1.6–1.9), remates redondeados y geometría limpia para leerse bien a 16–24 px.
- **Antigravity**: arco emblemático monocromo basado en el símbolo público de Antigravity.
- **Gemini Helium / Hydrogen / Argon**: átomos con 2, 1 y 3 órbitas respectivamente.
- **Neon / Carbon**: tubo de neón con N y anillo hexagonal de carbono.
- **Flash / Flash Lite**: rayo sólido vs. rayo contorneado con chispa.
- **Pro / Image / Orchestrator**: estrella facetada, marco de imagen con destello y hub con dos nodos.
- **Claude**: destello radial de 8 rayos; Opus de 12 rayos con núcleo sólido; Sonnet de 6 rayos con núcleo abierto.
- **GPT / GPT-OSS**: roseta de 6 pétalos y hexágono con `</>`.
- Los símbolos de modelos de terceros son glifos geométricos propios, no logotipos oficiales.

