import type { CatalogModelInfo } from "../src/model-meta.ts"

export interface DirectManagerStreamArgs {
  readonly modelID: string
  readonly variant?: string
  readonly defaultVariant?: string
  readonly request: any
  readonly options?: any
  readonly modelInfo?: CatalogModelInfo
}

export interface DirectManagerHandle {
  stream(args: DirectManagerStreamArgs): AsyncGenerator<any>
}

export function getDirectManager(): DirectManagerHandle
