#!/usr/bin/env node
// Inicia sesión con Google usando el OAuth propio de Antigravity CLI (`agy login`).
// OpenCode ejecuta este script desde el método de integración tipo "command":
// - si `agy` ya tiene sesión, termina al instante;
// - si no, lanza `agy login` (abre el navegador) y espera a que termine.
// Al final escribe una credencial marcador por stdout (OpenCode la guarda como conexión).
import { spawnSync } from "node:child_process"

const agy = process.argv[2] || process.env.AGY_BIN || "agy"
const marker = "antigravity-google-oauth"

function run(command, args, options) {
  return spawnSync(command, args, {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    windowsHide: true,
    ...options,
  })
}

let status
try {
  status = run(agy, ["login", "--status"], { windowsHide: true })
} catch (error) {
  process.stderr.write(`No se pudo ejecutar "${agy}": ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}

if (status.status === 0) {
  process.stdout.write(`${marker}\n`)
  process.exit(0)
}

process.stderr.write("Abriendo el inicio de sesión con Google de Antigravity...\n")

let login
try {
  // stdout del login no se imprime para no contaminar la credencial marcador.
  login = spawnSync(agy, ["login"], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    windowsHide: false,
  })
} catch (error) {
  process.stderr.write(`No se pudo lanzar "agy login": ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}

if (login.status !== 0) {
  process.stderr.write("No se completó el inicio de sesión con Google en Antigravity.\n")
  process.exit(login.status ?? 1)
}

process.stdout.write(`${marker}\n`)
process.exit(0)
