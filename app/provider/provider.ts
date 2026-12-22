// Direct runtime entry point. The ACP runtime lives in the companion plugin
// (app/src/bridge.ts). Keep this bundle surface limited to the Direct manager
// used by the AI SDK provider hook.
export { getDirectManager } from "./direct.ts"
