// Preload for smoke-platform-sim.mjs: when ATOOL_SIM_PLATFORM is set, pretend
// to run on that platform before any application module loads (several modules
// capture `process.platform` at import time). Real files/processes still run
// on the host OS underneath.
try {
  const sim = process.env.ATOOL_SIM_PLATFORM?.trim()
  if (sim) Object.defineProperty(process, "platform", { value: sim })
} catch {}
