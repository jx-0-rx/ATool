// Pure formatting and RPC helpers for the ATool Desktop (Rune) plugin.
// CommonJS only: OpenCode Desktop loads this file directly.

const RPC_ID = "antigravity-local";

const PLAN_LABELS = {
  off: "Off",
  direct: "Direct",
  acp: "ACP",
  "direct->acp": "Direct → ACP",
  "acp->direct": "ACP → Direct",
  "direct<->acp": "Direct ↔ ACP",
  "acp<->direct": "ACP ↔ Direct",
};

const FLIPPED_PLANS = {
  direct: "acp",
  acp: "direct",
  "direct->acp": "acp->direct",
  "acp->direct": "direct->acp",
  "direct<->acp": "acp<->direct",
  "acp<->direct": "direct<->acp",
};

function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number));
}

function normalizeMode(value) {
  const mode = String(value == null ? "" : value).trim().toLowerCase();
  return mode === "acp" || mode === "direct" ? mode : null;
}

function modeLabel(value) {
  return normalizeMode(value) === "direct" ? "Direct" : "ACP";
}

function modeDescription(value) {
  return normalizeMode(value) === "direct"
    ? "Direct (opt-in): OpenCode keeps its harness, tools, MCP, plans and context (non-ToS caveat)."
    : "ACP (default): agy acp runs its own agent loop, tools and session.";
}

function percentText(fraction, digits) {
  const places = typeof digits === "number" ? digits : 1;
  return (clamp01(fraction) * 100).toFixed(places) + "%";
}

function bucketLabel(bucket) {
  const name = String((bucket && bucket.name) || "").trim();
  const id = String((bucket && bucket.id) || "").trim();
  const window = String((bucket && bucket.window) || "").trim();
  const raw = (name + " " + id + " " + window).toLowerCase();
  if (/week|7.?day/.test(raw)) return "Weekly";
  if (/5.?hour|five.?hour|5h|rolling/.test(raw)) return "5-hour";
  if (/month|30.?day/.test(raw)) return "Monthly";
  if (/day|daily/.test(raw)) return "Daily";
  const cleaned = (name || id || "Quota")
    .replace(/limit remaining|limit|remaining|quota/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, 18) : "Quota";
}

function formatDuration(totalSeconds) {
  let seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds <= 0) return "now";
  const days = Math.floor(seconds / 86400);
  seconds -= days * 86400;
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  if (days > 0) return days + "d " + hours + "h";
  if (hours > 0) return hours + "h " + minutes + "m";
  if (minutes > 0) return minutes + "m " + seconds + "s";
  return seconds + "s";
}

function resetText(bucket, remaining, nowMs) {
  if (remaining >= 0.99995) return "Resets after the first message";
  const raw = bucket && typeof bucket.resetAt === "string" ? bucket.resetAt.trim() : "";
  if (!raw) return "";
  const target = Date.parse(raw);
  if (!Number.isFinite(target)) return "";
  const seconds = Math.round((target - nowMs) / 1000);
  if (seconds <= 0) return "Resets now";
  return "Resets in " + formatDuration(seconds);
}

function toneForRemaining(remaining) {
  if (remaining <= 0.05) return "danger";
  if (remaining <= 0.25) return "warning";
  return "success";
}

function statusColor(tone) {
  if (tone === "danger") return "status-danger";
  if (tone === "warning") return "status-warning";
  return "status-success";
}

function normalizeQuotaMetric(value) {
  const key = String(value == null ? "" : value)
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (key === "5h" || key === "fivehour" || key === "5hour") return "fiveHour";
  if (key === "lowest" || key === "low" || key === "minimum" || key === "min") return "lowest";
  return "weekly";
}

function bucketKind(rawBucket, label) {
  const raw = [rawBucket && rawBucket.name, rawBucket && rawBucket.id, rawBucket && rawBucket.window, label]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (/week|7.?day/.test(raw)) return "weekly";
  if (/5.?hour|five.?hour|5h|rolling/.test(raw)) return "fiveHour";
  if (/month|30.?day/.test(raw)) return "monthly";
  if (/day|daily/.test(raw)) return "daily";
  return "other";
}

/**
 * Normalizes the `usage` RPC payload into active quota groups and picks the
 * primary bucket for titlebar/pill/summary labels. Options: `{ metric:
 * "weekly" | "fiveHour" | "lowest", precision: "one" | "whole" }`.
 */
function parseUsage(usage, nowMs, options) {
  const opts = options && typeof options === "object" ? options : {};
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const metric = normalizeQuotaMetric(opts.metric);
  const places = opts.precision === "whole" ? 0 : 1;
  const rawGroups = usage && Array.isArray(usage.groups) ? usage.groups : [];
  const groups = [];
  const unavailable = [];
  const allBuckets = [];
  for (const rawGroup of rawGroups) {
    if (!rawGroup) continue;
    const groupName = typeof rawGroup.name === "string" && rawGroup.name.trim() ? rawGroup.name.trim() : "Antigravity";
    const buckets = [];
    for (const rawBucket of Array.isArray(rawGroup.buckets) ? rawGroup.buckets : []) {
      if (!rawBucket) continue;
      const label = bucketLabel(rawBucket);
      if (rawBucket.disabled === true) {
        unavailable.push({ group: groupName, label: label, id: rawBucket.id || label });
        continue;
      }
      const remaining = clamp01(rawBucket.remaining);
      const used = clamp01(1 - remaining);
      const tone = toneForRemaining(remaining);
      const bucket = {
        id: rawBucket.id || groupName + ":" + label,
        group: groupName,
        label: label,
        kind: bucketKind(rawBucket, label),
        window: String(rawBucket.window || ""),
        remaining: remaining,
        used: used,
        remainingPercent: remaining * 100,
        usedPercent: used * 100,
        remainingLabel: percentText(remaining, places),
        usedLabel: percentText(used, places),
        resetLabel: resetText(rawBucket, remaining, now),
        tone: tone,
        toneColor: statusColor(tone),
      };
      buckets.push(bucket);
      allBuckets.push(bucket);
    }
    if (buckets.length > 0) groups.push({ name: groupName, buckets: buckets });
  }
  let primary = null;
  if (allBuckets.length > 0) {
    const weekly = allBuckets.find((bucket) => bucket.kind === "weekly");
    const fiveHour = allBuckets.find((bucket) => bucket.kind === "fiveHour");
    if (metric === "lowest") {
      primary = allBuckets[0];
      for (const bucket of allBuckets) {
        if (bucket.remaining < primary.remaining - 1e-9) primary = bucket;
        else if (
          Math.abs(bucket.remaining - primary.remaining) <= 1e-9 &&
          bucket.kind === "weekly" &&
          primary.kind !== "weekly"
        ) {
          primary = bucket;
        }
      }
    } else if (metric === "fiveHour") {
      primary = fiveHour || weekly || allBuckets[0];
    } else {
      primary = weekly || allBuckets[0];
    }
  }
  return { groups: groups, unavailable: unavailable, primary: primary, metric: metric };
}

function unavailableGroupNames(unavailable) {
  const names = [];
  for (const item of unavailable || []) {
    if (item && item.group && names.indexOf(item.group) === -1) names.push(item.group);
  }
  return names;
}

function unavailableSummary(unavailable) {
  const groups = new Map();
  for (const item of unavailable || []) {
    if (!item || !item.group) continue;
    if (!groups.has(item.group)) groups.set(item.group, []);
    const labels = groups.get(item.group);
    if (item.label && labels.indexOf(item.label) === -1) labels.push(item.label);
  }
  const parts = [];
  for (const entry of groups.entries()) {
    const name = entry[0];
    const labels = entry[1];
    parts.push(labels.length > 0 ? name + " (" + labels.join(", ") + ")" : name);
  }
  return parts.join(" · ");
}

function sessionStats(usage, sessionId) {
  if (!usage || !sessionId || !Array.isArray(usage.sessions)) return null;
  const sessions = usage.sessions.filter((entry) => entry && entry.sessionID === sessionId);
  if (sessions.length === 0) return null;
  return sessions.find((entry) => entry.kind === "primary") || sessions[0];
}

function formatTokens(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "0";
  if (number >= 1000000) return (number / 1000000).toFixed(1) + "M";
  if (number >= 1000) return (number / 1000).toFixed(1) + "k";
  return String(Math.round(number));
}

function formatUsd(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return "$0.00";
  if (number === 0) return "$0.00";
  if (number >= 1) return "$" + number.toFixed(2);
  if (number >= 0.01) return "$" + number.toFixed(3);
  return "$" + number.toFixed(4);
}

function formatUpdated(nowMs, timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const seconds = Math.max(0, Math.round((nowMs - timestamp) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return seconds + "s ago";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m ago";
  const hours = Math.floor(minutes / 60);
  return hours + "h ago";
}

function planLabel(plan) {
  const key = String(plan == null ? "" : plan).trim().toLowerCase();
  if (!key || key === "off") return "Off";
  return PLAN_LABELS[key] || key;
}

function flipPlan(plan) {
  const key = String(plan == null ? "" : plan).trim().toLowerCase();
  return FLIPPED_PLANS[key] || "";
}

function describeTaskState(taskMode) {
  if (!taskMode || typeof taskMode !== "object") return null;
  const active = taskMode.active === true && taskMode.plan && taskMode.plan !== "off";
  const pending = typeof taskMode.pending === "string" && taskMode.pending && taskMode.pending !== "off" ? taskMode.pending : "";
  if (!active && !pending) return null;
  return {
    active: Boolean(active),
    plan: active ? String(taskMode.plan) : "",
    planLabel: active ? planLabel(taskMode.plan) : "",
    effective: normalizeMode(taskMode.effective) || normalizeMode(taskMode.transport) || "acp",
    pending: pending,
    pendingLabel: pending ? planLabel(pending) : "",
  };
}

function rpcErrorMessage(res, fallback) {
  if (!res) return fallback;
  const json = res.json;
  if (json && typeof json === "object") {
    if (typeof json.message === "string" && json.message.trim()) return json.message.trim();
    if (json.data && typeof json.data === "object" && typeof json.data.message === "string") return json.data.message.trim();
  }
  if (typeof res.error === "string" && res.error.trim()) return res.error.trim();
  if (res.status) return fallback + " (HTTP " + res.status + ")";
  return fallback;
}

function unwrapRpcJson(res) {
  let body = res ? res.json : undefined;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    if (Object.prototype.hasOwnProperty.call(body, "output")) return body.output;
    if (body.data && typeof body.data === "object" && Object.prototype.hasOwnProperty.call(body.data, "output")) {
      return body.data.output;
    }
  }
  return body;
}

function rpcCall(Server, method, input) {
  if (!Server || typeof Server.RpcAsync !== "function") {
    return Promise.reject(new Error("Server.RpcAsync is unavailable in this OpenCode build"));
  }
  return Promise.resolve()
    .then(() => Server.RpcAsync(RPC_ID, method, input || {}))
    .then((res) => {
      if (!res || res.ok !== true) throw new Error(rpcErrorMessage(res, "ATool RPC " + method + " failed"));
      return unwrapRpcJson(res);
    });
}

function hashString(value) {
  let hash = 0;
  const text = String(value == null ? "" : value);
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return hash;
}

module.exports = {
  RPC_ID: RPC_ID,
  clamp01: clamp01,
  normalizeMode: normalizeMode,
  modeLabel: modeLabel,
  modeDescription: modeDescription,
  percentText: percentText,
  bucketLabel: bucketLabel,
  formatDuration: formatDuration,
  resetText: resetText,
  toneForRemaining: toneForRemaining,
  statusColor: statusColor,
  normalizeQuotaMetric: normalizeQuotaMetric,
  parseUsage: parseUsage,
  unavailableGroupNames: unavailableGroupNames,
  unavailableSummary: unavailableSummary,
  sessionStats: sessionStats,
  formatTokens: formatTokens,
  formatUsd: formatUsd,
  formatUpdated: formatUpdated,
  planLabel: planLabel,
  flipPlan: flipPlan,
  describeTaskState: describeTaskState,
  rpcErrorMessage: rpcErrorMessage,
  unwrapRpcJson: unwrapRpcJson,
  rpcCall: rpcCall,
  hashString: hashString,
};
