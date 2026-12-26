import { main } from "./app/scripts/atool.mjs"

const code = await main(process.argv.slice(2))
if (typeof code === "number" && code !== 0) process.exitCode = code
