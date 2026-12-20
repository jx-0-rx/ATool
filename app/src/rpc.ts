import { Rpc } from "@opencode/plugin/rpc"

const emptyInput = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const

const usageInput = {
  type: "object",
  properties: {
    includeQuota: { type: "boolean" },
  },
  additionalProperties: false,
} as const

const bucketSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    description: { type: "string" },
    window: { type: "string" },
    remaining: { type: "number" },
    resetAt: { type: "string" },
    disabled: { type: "boolean" },
  },
  required: ["id", "name", "window", "remaining", "resetAt"],
  additionalProperties: false,
} as const

const groupSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    buckets: { type: "array", items: bucketSchema },
  },
  required: ["name", "buckets"],
  additionalProperties: false,
} as const

const cumulativeSchema = {
  type: "object",
  properties: {
    turns: { type: "number" },
    inputTokens: { type: "number" },
    nonCachedInputTokens: { type: "number" },
    cacheReadInputTokens: { type: "number" },
    cacheWriteInputTokens: { type: "number" },
    outputTokens: { type: "number" },
    reasoningTokens: { type: "number" },
    totalTokens: { type: "number" },
    costUsd: { type: "number" },
  },
  required: [
    "turns",
    "inputTokens",
    "nonCachedInputTokens",
    "cacheReadInputTokens",
    "cacheWriteInputTokens",
    "outputTokens",
    "reasoningTokens",
    "totalTokens",
  ],
  additionalProperties: false,
} as const

const costFieldProperties = {
  costUsd: { type: "number" },
  costInputUsd: { type: "number" },
  costCacheReadUsd: { type: "number" },
  costCacheWriteUsd: { type: "number" },
  costOutputUsd: { type: "number" },
  pricingModel: { type: "string" },
  pricingProvider: { type: "string" },
  pricingSource: { type: "string" },
  rateInputPerMillion: { type: "number" },
  rateCacheReadPerMillion: { type: "number" },
  rateCacheWritePerMillion: { type: "number" },
  rateOutputPerMillion: { type: "number" },
  longContext: { type: "boolean" },
} as const

const turnSnapshotSchema = {
  type: "object",
  properties: {
    updatedAt: { type: "number" },
    kind: { type: "string" },
    agent: { type: "string" },
    mode: { type: "string" },
    transport: { type: "string" },
    modelID: { type: "string" },
    variant: { type: "string" },
    contextUsed: { type: "number" },
    contextSize: { type: "number" },
    contextPercent: { type: "number" },
    inputTokens: { type: "number" },
    nonCachedInputTokens: { type: "number" },
    cacheReadInputTokens: { type: "number" },
    cacheWriteInputTokens: { type: "number" },
    outputTokens: { type: "number" },
    reasoningTokens: { type: "number" },
    totalTokens: { type: "number" },
    cacheHitPercent: { type: "number" },
    ...costFieldProperties,
  },
  required: ["updatedAt"],
  additionalProperties: false,
} as const

const sessionStatsSchema = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    acpSessionId: { type: "string" },
    updatedAt: { type: "number" },
    turns: { type: "number" },
    kind: { type: "string" },
    agent: { type: "string" },
    mode: { type: "string" },
    transport: { type: "string" },
    modelID: { type: "string" },
    variant: { type: "string" },
    contextUsed: { type: "number" },
    contextSize: { type: "number" },
    contextPercent: { type: "number" },
    inputTokens: { type: "number" },
    nonCachedInputTokens: { type: "number" },
    cacheReadInputTokens: { type: "number" },
    cacheWriteInputTokens: { type: "number" },
    outputTokens: { type: "number" },
    reasoningTokens: { type: "number" },
    totalTokens: { type: "number" },
    cacheHitPercent: { type: "number" },
    rawUsageJson: { type: "string" },
    turnUsageJson: { type: "string" },
    ...costFieldProperties,
    cumulative: cumulativeSchema,
    recentTurns: { type: "array", items: turnSnapshotSchema },
  },
  required: ["sessionID", "updatedAt", "turns", "cumulative"],
  additionalProperties: false,
} as const

export const AntigravityRpc = Rpc.define({
  id: "antigravity-local",
  methods: {
    usage: {
      input: usageInput,
      output: {
        type: "object",
        properties: {
          groups: { type: "array", items: groupSchema },
          sessions: { type: "array", items: sessionStatsSchema },
        },
        required: ["groups", "sessions"],
        additionalProperties: false,
      },
    },
    reloadModels: {
      input: emptyInput,
      output: {
        type: "object",
        properties: {
          modelCount: { type: "number" },
        },
        required: ["modelCount"],
        additionalProperties: false,
      },
    },
    mode: {
      input: emptyInput,
      output: {
        type: "object",
        properties: {
          transport: { type: "string", enum: ["acp", "direct"] },
        },
        required: ["transport"],
        additionalProperties: false,
      },
    },
    setMode: {
      input: {
        type: "object",
        properties: {
          transport: { type: "string", enum: ["acp", "direct"] },
        },
        required: ["transport"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          transport: { type: "string", enum: ["acp", "direct"] },
          modelCount: { type: "number" },
        },
        required: ["transport", "modelCount"],
        additionalProperties: false,
      },
    },
    status: {
      input: emptyInput,
      output: {
        type: "object",
        properties: {
          connected: { type: "boolean" },
          modelCount: { type: "number" },
          binary: { type: "string" },
          transport: { type: "string", enum: ["acp", "direct"] },
          lastError: { type: "string" },
        },
        required: ["connected", "modelCount", "binary", "transport"],
        additionalProperties: false,
      },
    },
    checkUpdate: {
      input: emptyInput,
      output: {
        type: "object",
        properties: {
          currentVersion: { type: "string" },
          latestVersion: { type: "string" },
          updateAvailable: { type: "boolean" },
          releaseName: { type: "string" },
          releaseUrl: { type: "string" },
          publishedAt: { type: "string" },
          notes: { type: "string" },
          archiveName: { type: "string" },
        },
        required: ["currentVersion", "latestVersion", "updateAvailable"],
        additionalProperties: false,
      },
    },
    installUpdate: {
      input: emptyInput,
      output: {
        type: "object",
        properties: {
          updated: { type: "boolean" },
          currentVersion: { type: "string" },
          latestVersion: { type: "string" },
          installedVersion: { type: "string" },
          reloadRequired: { type: "boolean" },
          releaseName: { type: "string" },
          releaseUrl: { type: "string" },
          notes: { type: "string" },
          archiveName: { type: "string" },
        },
        required: ["updated", "currentVersion", "latestVersion", "installedVersion", "reloadRequired"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
