# ATool - Antigravity para OpenCode (proveedor + plugin compañero)

ATool instala la integración de **Google Antigravity** en **OpenCode V2** (2.6.x). Se compone de dos piezas:

1. **Proveedor nativo `antigravity`** (`app\provider\provider.mjs`): expone los modelos descubiertos con variantes de razonamiento y puede ejecutar cada turno en:
   - **modo directo** (por defecto): OpenCode ejecuta todo su harness (contexto, system prompt, herramientas, planes, compactación y uso/caché) y Antigravity solo aporta el modelo vía Cloud Code;
   - **modo ACP** (respaldo/comparación): `agy acp` ejecuta su propio agente, herramientas y sesión.
2. **Plugin compañero** (`app\src\`, cargado con `companionOnly: true`): catálogo dinámico de modelos desde `agy acp`, puente de permisos para ACP, hook de títulos local, login con Google usando la sesión de `agy`, comandos TUI `/agy-mode`, `/agy-usage`, `/agy-stats`, y RPC `antigravity-local/{mode,setMode,status,usage,reloadModels}`.

La credencial OAuth se reutiliza del llavero del sistema de `agy` (`gemini:antigravity-unified`; Windows Credential Manager, Keychain o secret-tool); no se guardan tokens en archivos del proyecto. El proveedor directo integra errores tipados de OpenCode, compactación automática por overflow, herramientas dinámicas/MCP, effort, opciones nativas, continuación de respuestas, `$ref`, multimedia inline, codecs nativos por familia (**Gemini, Claude y GPT/OpenAI**, con `parametersJsonSchema` y firmas de pensamiento) y **coste API equivalente con tarifas oficiales** (entrada sin caché, caché lectura/escritura, salida con razonamiento incluido, contexto largo y cambios de precio con fecha). Las familias desconocidas se rechazan en Directo con `UnsupportedOperation`.

## Contenido

```
ATool\
  README.md        Este archivo
  install.ps1      Instalador / actualizador
  uninstall.ps1    Desinstalador
  check.ps1        Diagnóstico
  app\
    package.json
    models.json
    provider\      provider.mjs (compilado), provider.ts y direct.ts (fuente)
    src\           Plugin compañero (TypeScript)
    scripts\       Login con Google vía agy
    assets\icons\  Símbolos SVG (formas monocromas derivadas de iconos originales)
```

## Requisitos

- Windows con PowerShell.
- **OpenCode V2** (probado con 2.6.4).
- **Antigravity CLI** `agy` >= 1.5.x en PATH con sesión iniciada (`agy login --status`).
- No requiere administrador.

## Instalación

En PowerShell dentro de la carpeta `ATool`:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

El instalador:

- Respalda `opencode.json`/`opencode.jsonc` (`.atool.bak` y con fecha).
- Copia `app\` a `%USERPROFILE%\.config\opencode\antigravity-local`.
- Configura `providers.antigravity` con `models: {}` (los modelos se descubren dinámicamente) y el plugin compañero; conserva el modo (`transport`) elegido si ya existía, o usa `direct` por defecto.
- Quita plugins de Antigravity anteriores para evitar duplicados.
- Recarga OpenCode.

## Uso

```powershell
opencode models
opencode run -m "antigravity/gemini-helium" "tu prompt"
opencode run -m "antigravity/gemini-helium#medium" "tu prompt"
opencode run -m "antigravity/gemini-4-hydrogen#xhigh" "tu prompt"
```

- En la TUI: `/models` para elegir modelo/variante, `/agy-mode` para alternar **Directo / ACP**, `/agy-usage` para ver cuota, uso/caché y **coste API equivalente** (desglose por turno, tarifa oficial aplicada y acumulado), y `/agy-stats` para ver el detalle de los últimos turnos (tokens, caché, razonamiento y coste). OpenCode también recibe `model.cost` oficial, así que `step_finish.cost` muestra el coste nativo con tramos de contexto largo. El coste es una equivalencia con precios oficiales (Gemini, Claude, GPT-OSS/GPT), no lo que cobra la suscripción; los modelos sin tarifa oficial se muestran como `sin tarifa`.
- Login (si `agy` no tiene sesión): `/connect` → **Antigravity** → **Sign in with Google (Antigravity)**, o directamente `agy login`.
- Diagnóstico:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\check.ps1
  ```
- RPC de depuración:
  ```powershell
  opencode api post "/api/rpc/antigravity-local/status?location[directory]=." --data '{"input":{}}'
  opencode api post "/api/rpc/antigravity-local/mode?location[directory]=." --data '{"input":{}}'
  opencode api post "/api/rpc/antigravity-local/usage?location[directory]=." --data '{"input":{}}'
  ```

## Desinstalar

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

Quita el proveedor y el plugin de `opencode.json` (con respaldo), borra `%USERPROFILE%\.config\opencode\antigravity-local` y los archivos de sesión/puente. No toca tu sesión de `agy` ni la app Antigravity.

## Nota

ATool no incluye datos personales ni credenciales: la sesión de Google la gestiona `agy` en el llavero del sistema.
