// UI renderers for the ATool Desktop (Rune) plugin. All render callbacks are
// synchronous and build declarative ui.* trees from cached controller state.

const ui = require("@opencode/ui");
const fmt = require("./format.js");

const BODY = Object.freeze({ size: 13, lineHeight: 20, color: "text-base", wrap: true });
const MUTED = Object.freeze({ size: 12, lineHeight: 18, color: "text-weak", wrap: true });
const SMALL = Object.freeze({ size: 11.5, lineHeight: 17, color: "text-weak", wrap: true });
const LABEL = Object.freeze({ size: 11, lineHeight: 16, weight: "medium", color: "text-weak" });
const H2 = Object.freeze({ size: 14, lineHeight: 20, weight: "semibold", color: "text-strong" });
const VALUE = Object.freeze({ size: 13, lineHeight: 19, color: "text-base", wrap: true });
const CARD = Object.freeze({ w: "full", fill: "surface-1", border: "border-weak", radius: 12, pad: 14, gap: 10 });
const MINI_CARD = Object.freeze({ grow: 1, minW: 190, fill: "surface-2", radius: 10, pad: 10, gap: 6 });

function logoMark(size) {
  return ui.box(
    { w: size, h: size, fill: "accent", radius: Math.max(6, Math.round(size * 0.28)), center: true, shrink: false },
    [ui.icon("atool", { size: Math.round(size * 0.58), color: "text-on-accent" })]
  );
}

function press(view, callback) {
  return view && typeof view.Handler === "function" ? view.Handler(callback) : callback;
}

function button(view, text, callback, options) {
  const props = Object.assign(
    { text: text, size: "small", variant: "outline", onPress: press(view, callback) },
    options || {}
  );
  return ui.button(props);
}

function kv(label, value, valueProps) {
  const props = Object.assign({}, VALUE, valueProps || {});
  const node =
    value != null && typeof value === "object" && !Array.isArray(value)
      ? value
      : ui.text(value == null || value === "" ? "—" : String(value), props);
  return ui.col({ gap: 2, shrink: true }, [ui.text(label, LABEL), node]);
}

function statusBadge(env) {
  const state = env.state;
  if (!state.loaded && (state.loading || state.refreshing)) return ui.badge({ text: "Loading", variant: "subtle", icon: "atool" });
  if (state.error && !state.loaded) return ui.badge({ text: "Unavailable", variant: "danger" });
  if (state.error) return ui.badge({ text: "Partial", variant: "warning" });
  if (state.status && state.status.lastError) return ui.badge({ text: "Provider warning", variant: "warning" });
  return ui.badge({ text: "Ready", variant: "success" });
}

function loadingRow(message) {
  return ui.row({ gap: 8, align: "center", wrap: true }, [
    ui.loader({ size: 14 }),
    ui.text(message, MUTED),
  ]);
}

function errorBanner(env, view) {
  const message = env.state.error;
  if (!message) return null;
  return ui.row(
    { w: "full", gap: 10, align: "center", wrap: true, fill: "status-danger-bg", border: "status-danger", radius: 10, pad: 10 },
    [
      ui.text(message, { size: 12.5, lineHeight: 18, color: "status-danger-strong", wrap: true, grow: 1 }),
      button(view, "Retry", () => env.actions.refresh(true), { variant: "outline" }),
    ]
  );
}

function prefsOf(env) {
  return env && env.state && env.state.prefs ? env.state.prefs : {};
}

function usageSummary(env) {
  const prefs = prefsOf(env);
  return fmt.parseUsage(env.state.usage, Date.now(), {
    metric: prefs.quotaMetric,
    precision: prefs.quotaPrecision,
  });
}

function isCompactDensity(env) {
  return prefsOf(env).density === "compact";
}

function cardStyle(env) {
  if (!isCompactDensity(env)) return CARD;
  return { w: "full", fill: "surface-1", border: "border-weak", radius: 12, pad: 10, gap: 7 };
}

function miniCardStyle(env) {
  if (!isCompactDensity(env)) return MINI_CARD;
  return { grow: 1, minW: 190, fill: "surface-2", radius: 10, pad: 8, gap: 4 };
}

function sectionCard(env, title, subtitle, right, children) {
  const headerChildren = [
    ui.col({ gap: 2, grow: 1, shrink: true }, [
      ui.text(title, H2),
      subtitle ? ui.text(subtitle, MUTED) : null,
    ].filter(Boolean)),
    right || null,
  ].filter(Boolean);
  return ui.col(cardStyle(env), [
    ui.row({ w: "full", justify: "between", align: "start", gap: 8, wrap: true }, headerChildren),
    ...children.filter(Boolean),
  ]);
}

function effectiveMode(env) {
  const task = fmt.describeTaskState(env.state.taskMode);
  return task && task.active ? task.effective : env.state.mode;
}

// ---------- Quota ----------

function quotaBucketBlock(env, bucket, options) {
  const compact = Boolean(options && options.compact);
  if (compact) {
    return ui.col({ w: "full", gap: 4 }, [
      ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
        ui.text(bucket.label, { size: 12.5, lineHeight: 18, weight: "medium", color: "text-strong" }),
        ui.row({ gap: 5, align: "center", wrap: true }, [
          ui.text(bucket.remainingLabel + " left", { size: 12, lineHeight: 18, weight: "semibold", color: bucket.toneColor }),
          ui.text("· " + bucket.usedLabel + " used", { size: 12, lineHeight: 18, color: "text-weak" }),
        ]),
      ].filter(Boolean)),
      ui.progressBar({
        w: "full",
        value: Math.round(bucket.remainingPercent * 10) / 10,
        max: 100,
        tone: bucket.tone,
        height: 6,
        label: bucket.label + " available quota",
      }),
    ]);
  }
  const header = ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
    ui.text(bucket.label, { size: 13, lineHeight: 18, weight: "medium", color: "text-strong" }),
    bucket.resetLabel ? ui.text(bucket.resetLabel, { size: 11.5, lineHeight: 16, color: "text-weak" }) : null,
  ].filter(Boolean));
  const bar = ui.progressBar({
    w: "full",
    value: Math.round(bucket.remainingPercent * 10) / 10,
    max: 100,
    tone: bucket.tone,
    height: compact ? 6 : 8,
    label: bucket.label + " available quota",
  });
  const parts = ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
    ui.row({ gap: 6, align: "center" }, [
      ui.text("Available", { size: 12, lineHeight: 18, color: "text-weak" }),
      ui.metric({ value: bucket.remainingPercent, text: bucket.remainingLabel, size: 14, weight: "semibold", color: bucket.toneColor }),
    ]),
    ui.row({ gap: 6, align: "center" }, [
      ui.text("Consumed", { size: 12, lineHeight: 18, color: "text-weak" }),
      ui.metric({ value: bucket.usedPercent, text: bucket.usedLabel, size: 14, weight: "semibold", color: "text-base" }),
    ]),
  ]);
  return ui.col({ w: "full", gap: 6 }, [header, bar, parts]);
}

function quotaContent(env, options) {
  const state = env.state;
  if (!state.usage) {
    if (!state.loaded && (state.loading || state.refreshing)) return [loadingRow("Reading Antigravity limits…")];
    if (state.error) return [ui.text("Quota data is unavailable until the server answers. Use Retry above.", MUTED)];
    return [ui.text("No quota data has been loaded yet.", MUTED)];
  }
  const summary = usageSummary(env);
  const compactDensity = isCompactDensity(env);
  const nodes = [];
  if (summary.groups.length === 0) {
    nodes.push(ui.text("Antigravity did not report any active quota buckets for this account.", MUTED));
  }
  for (const group of summary.groups) {
    const groupChildren = [];
    if (summary.groups.length > 1) {
      groupChildren.push(ui.text(group.name, { size: 11.5, lineHeight: 17, weight: "semibold", color: "text-weak" }));
    }
    for (const bucket of group.buckets) groupChildren.push(quotaBucketBlock(env, bucket, options));
    nodes.push(ui.col({ w: "full", gap: compactDensity ? 7 : 10 }, groupChildren));
  }
  const unavailable = fmt.unavailableSummary(summary.unavailable);
  if (unavailable && prefsOf(env).showDisabledBuckets !== false) {
    nodes.push(ui.text("Quota buckets disabled on this plan: " + unavailable + ".", SMALL));
  }
  return nodes;
}

// ---------- Mode ----------

function modeButtons(env, view, options) {
  const state = env.state;
  const opts = options || {};
  const disabled = state.switching === true || opts.disabled === true || !state.loaded;
  const active = state.mode;
  const buttons = [];
  for (const value of ["acp", "direct"]) {
    buttons.push(
      button(view, fmt.modeLabel(value), () => env.actions.setMode(value), {
        key: "mode-" + value,
        variant: active === value ? "primary" : "outline",
        pressed: active === value,
        disabled: disabled,
      })
    );
  }
  if (state.switching) buttons.push(ui.loader({ size: 13 }));
  return ui.row({ gap: 8, align: "center", wrap: true }, buttons);
}

function modeControls(env, view, options) {
  const state = env.state;
  const task = fmt.describeTaskState(state.taskMode);
  const compact = Boolean(options && options.compact);
  const children = [modeButtons(env, view, options)];
  if (!compact) {
    children.push(ui.text(fmt.modeDescription("direct"), MUTED));
    children.push(ui.text(fmt.modeDescription("acp"), MUTED));
  }
  if (task) {
    if (task.active) {
      children.push(
        ui.row({ gap: 8, align: "center", wrap: true }, [
          ui.badge({ text: "Task override: " + task.planLabel, variant: "warning" }),
          ui.text("Effective mode: " + fmt.modeLabel(task.effective), { size: 12, lineHeight: 18, weight: "medium", color: "text-base" }),
        ])
      );
      if (!options || options.actions !== false) {
        children.push(
          ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            button(view, "Flip task plan", () => env.actions.flipTaskMode(), {
              key: "task-flip",
              disabled: state.switching === true,
            }),
            button(view, "Clear override", () => env.actions.clearTaskOverride(), {
              key: "task-clear",
              variant: "ghost",
              disabled: state.switching === true,
            }),
          ])
        );
      }
    }
    if (task.pending) {
      children.push(ui.text("Next task plan: " + task.pendingLabel + " (applies when the next task starts).", SMALL));
    }
  }
  return ui.col({ w: "full", gap: 8 }, children);
}

const TASK_PLAN_CHOICES = [
  { value: "off", label: "Off" },
  { value: "direct", label: "Direct" },
  { value: "acp", label: "ACP" },
  { value: "direct->acp", label: "Direct \u2192 ACP" },
  { value: "acp->direct", label: "ACP \u2192 Direct" },
  { value: "direct<->acp", label: "Direct \u2194 ACP" },
  { value: "acp<->direct", label: "ACP \u2194 Direct" },
];

function taskPlanControls(env, view) {
  const state = env.state;
  const task = fmt.describeTaskState(state.taskMode);
  const target = state.taskTarget === "next" ? "next" : "session";
  const hasSession = env.hasSession();
  const selected = target === "next" ? (task && task.pending ? task.pending : "off") : task && task.active ? task.plan : "off";
  const disabled = state.switching === true || !state.loaded;
  const children = [];
  children.push(
    ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
      ui.text("Apply to", { size: 12, lineHeight: 18, weight: "medium", color: "text-weak" }),
      ui.segmented({
        key: "task-target",
        items: [
          { id: "session", label: "This session" },
          { id: "next", label: "Next task" },
        ],
        value: target,
        showLabels: true,
        onChange: press(view, (event) => env.actions.setTaskTarget(event && event.value)),
      }),
    ])
  );
  const planButtons = TASK_PLAN_CHOICES.map((choice) =>
    button(view, choice.label, () => env.actions.applyTaskPlan(choice.value, target), {
      key: "task-plan-" + choice.value,
      variant: selected === choice.value ? "primary" : "outline",
      pressed: selected === choice.value,
      disabled: disabled || (target === "session" && !hasSession),
      size: "small",
    })
  );
  children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, planButtons));
  const status = [];
  status.push(
    ui.text(
      "This session: " +
        (task && task.active
          ? task.planLabel + " (effective " + fmt.modeLabel(task.effective) + ")"
          : "no override") +
        "  \u00b7  Next task: " +
        (task && task.pending ? task.pendingLabel : "none"),
      SMALL
    )
  );
  if (target === "session" && !hasSession) {
    status.push(ui.text("Open a session to assign a per-session plan; next-task plans work without a session.", SMALL));
  } else {
    status.push(
      ui.text("Handoff plans switch transport between stages. Flip and Clear in the popover act on the active session plan.", SMALL)
    );
  }
  children.push(ui.col({ w: "full", gap: 3 }, status));
  return ui.col({ w: "full", gap: 8 }, children);
}

function syncScopeText(scope) {
  if (scope === "cli") return "CLI";
  if (scope === "app") return "App/IDE";
  if (scope === "all") return "CLI + App/IDE";
  return "Off";
}

function antigravitySessionsContent(env, view) {
  const state = env.state;
  const sync = state.sync;
  const busy = state.syncBusy === true;
  const rows = [];

  if (!sync) {
    rows.push(
      ui.text("Session sync is unavailable on this OpenCode server. Update ATool and reload OpenCode to enable it.", SMALL)
    );
  } else {
    rows.push(
      ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
        ui.text("Watch Antigravity stores", { size: 12, lineHeight: 18, weight: "medium", color: "text-weak" }),
        ui.segmented({
          key: "sync-scope",
          items: [
            { id: "off", label: "Off" },
            { id: "cli", label: "CLI" },
            { id: "app", label: "App/IDE" },
            { id: "all", label: "Both" },
          ],
          value: String(sync.scope || "off"),
          showLabels: true,
          onChange: press(view, (event) => env.actions.setSyncScope(event && event.value)),
        }),
      ])
    );
    rows.push(
      ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
        ui.col({ grow: 1, shrink: true, gap: 1 }, [
          ui.text("Overwrite OpenCode mirrors", { size: 12.5, lineHeight: 18, weight: "medium", color: "text-base" }),
          ui.text(
            "Antigravity changes replace linked mirrors even after OpenCode edits; paused links retry once the mirror is closed.",
            SMALL
          ),
        ]),
        ui.switch({
          key: "sync-overwrite",
          label: "Overwrite OpenCode mirrors",
          checked: sync.overwrite === true,
          disabled: busy,
          onChange: press(view, (event) => env.actions.setSyncOverwrite(event && event.checked === true)),
        }),
      ])
    );
    const paused = Number(sync.paused) || 0;
    rows.push(
      ui.text(
        "Watcher: " +
          (sync.watcher ? "running" : "stopped") +
          "  \u00b7  Stores: " +
          syncScopeText(sync.scope) +
          "  \u00b7  Linked sessions: " +
          (Number(sync.links) || 0) +
          (paused > 0 ? " (" + paused + " paused)" : "") +
          "  \u00b7  Overwrite: " +
          (sync.overwrite ? "on" : "off"),
        SMALL
      )
    );
    rows.push(
      ui.text(
        "New Antigravity conversations are imported after they settle. Linked mirrors refresh when Antigravity changes while OpenCode is idle. Antigravity's stores are read-only and never modified.",
        SMALL
      )
    );
  }

  rows.push(ui.divider({ w: "full" }));
  rows.push(
    ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
      ui.col({ grow: 1, shrink: true, gap: 1 }, [
        ui.text("Import a conversation", { size: 12.5, lineHeight: 18, weight: "medium", color: "text-strong" }),
        ui.text(
          "Browse recent Antigravity CLI and App/IDE conversations and import one into the current project folder. The source conversation stays unchanged.",
          SMALL
        ),
      ]),
      button(
        view,
        state.sessionsLoading ? "Loading." : Array.isArray(state.sessions) ? "Refresh list" : "Load sessions",
        () => env.actions.loadSessions(),
        {
          key: "load-import-sessions",
          variant: "outline",
          loading: state.sessionsLoading === true,
          disabled: state.importingId !== "",
        }
      ),
    ])
  );
  if (state.sessionsError) {
    rows.push(
      ui.text("Could not list sessions: " + state.sessionsError, {
        size: 12,
        lineHeight: 18,
        color: "status-danger-strong",
        wrap: true,
      })
    );
  }
  if (Array.isArray(state.sessions)) {
    if (state.sessions.length === 0) {
      rows.push(ui.text("No Antigravity conversations were found in the CLI or App/IDE stores.", SMALL));
    } else {
      const list = state.sessions.slice(0, 12).map((session) => {
        const title = session.title ? String(session.title) : "(untitled)";
        const shortTitle = title.length > 90 ? title.slice(0, 87) + "..." : title;
        const storeLabel = session.store === "antigravity-cli" ? "CLI" : "App/IDE";
        const steps = Number(session.stepCount) || 0;
        const when = session.updatedAt ? new Date(session.updatedAt).toISOString().slice(0, 10) : "";
        return ui.row({ key: "import-row-" + session.id, w: "full", gap: 8, align: "center", wrap: true }, [
          ui.col({ grow: 1, shrink: true, gap: 1 }, [
            ui.text(shortTitle, { size: 12.5, lineHeight: 18, weight: "medium", color: "text-strong", wrap: true }),
            ui.text(
              [storeLabel, steps + " step" + (steps === 1 ? "" : "s"), when, session.workspace]
                .filter(Boolean)
                .join(" \u00b7 "),
              SMALL
            ),
          ]),
          button(view, state.importingId === session.id ? "Importing." : "Import", () => env.actions.importSession(session), {
            key: "import-" + session.id,
            variant: "outline",
            loading: state.importingId === session.id,
            disabled: Boolean(state.importingId),
          }),
        ]);
      });
      rows.push(ui.col({ w: "full", gap: 4 }, list));
      if (state.sessions.length > 12) {
        rows.push(ui.text("Showing the 12 most recent of " + state.sessions.length + " conversations.", SMALL));
      }
    }
  }
  return rows;
}

// ---------- Session ----------

function sessionContent(env, sessionId, options) {
  const state = env.state;
  const compact = Boolean(options && options.compact);
  if (!sessionId) return [ui.text("Open a session to see session-specific usage.", MUTED)];
  if (!state.usage) {
    return [state.loaded ? ui.text("Session usage is unavailable right now.", MUTED) : loadingRow("Reading session usage…")];
  }
  const s = fmt.sessionStats(state.usage, sessionId);
  if (!s) {
    return [
      ui.text("No Antigravity usage recorded for this session yet.", MUTED),
      ui.text("Send a prompt with an antigravity/* model; tokens, cache and cost will appear here.", SMALL),
    ];
  }
  const contextUsed = Number(s.contextUsed) || 0;
  const contextSize = Number(s.contextSize) || 0;
  const contextPercentRaw = Number(s.contextPercent);
  const contextPercent = Number.isFinite(contextPercentRaw) && contextPercentRaw > 0
    ? Math.min(100, contextPercentRaw)
    : contextSize > 0
      ? Math.min(100, (contextUsed / contextSize) * 100)
      : 0;
  const cumulative = s.cumulative && typeof s.cumulative === "object" ? s.cumulative : {};
  const rows = [];
  rows.push(
    ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
      ui.text("Model", LABEL),
      ui.row({ gap: 6, align: "center", wrap: true }, [
        ui.badge({ text: fmt.modeLabel(s.transport || state.mode), variant: (s.transport || state.mode) === "acp" ? "warning" : "accent" }),
        ui.text((s.modelID || "unknown") + (s.variant ? " · " + s.variant : ""), { size: 12.5, lineHeight: 18, weight: "medium", color: "text-base" }),
      ]),
    ])
  );
  if (contextSize > 0 || contextUsed > 0) {
    rows.push(
      ui.col({ w: "full", gap: 5 }, [
        ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
          ui.text("Context window", LABEL),
          ui.text(fmt.formatTokens(contextUsed) + " / " + fmt.formatTokens(contextSize) + " tokens · " + contextPercent.toFixed(2) + "% used", { size: 12, lineHeight: 18, color: "text-base" }),
        ]),
        ui.progressBar({ w: "full", value: Math.round(contextPercent * 10) / 10, max: 100, tone: contextPercent >= 90 ? "danger" : contextPercent >= 70 ? "warning" : "accent", height: 6, label: "Context window used" }),
      ])
    );
  }
  const totals = Number(s.totalTokens) || 0;
  if (totals > 0) {
    rows.push(
      kv(
        "Tokens",
        fmt.formatTokens(totals) + " total · input " + fmt.formatTokens(s.inputTokens) + " · cache read " + fmt.formatTokens(s.cacheReadInputTokens) + " · output " + fmt.formatTokens(s.outputTokens) + " · cache hit " + (Number.isFinite(Number(s.cacheHitPercent)) ? Number(s.cacheHitPercent).toFixed(1) : "0.0") + "%",
        { size: 12.5, lineHeight: 18 }
      )
    );
  }
  const costParts = [];
  if (Number.isFinite(Number(s.costUsd))) costParts.push("latest turn " + fmt.formatUsd(s.costUsd));
  if (Number.isFinite(Number(cumulative.costUsd))) costParts.push("cumulative " + fmt.formatUsd(cumulative.costUsd));
  if (costParts.length > 0) {
    rows.push(
      kv(
        "Equivalent API cost",
        costParts.join(" · ") + (s.turns != null ? " · " + s.turns + " turns" : ""),
        { size: 12.5, lineHeight: 18 }
      )
    );
  }
  if (!compact && Array.isArray(s.recentTurns) && s.recentTurns.length > 0) {
    rows.push(ui.text("Recent turns", LABEL));
    for (const turn of s.recentTurns.slice(-3).reverse()) {
      const when = typeof turn.updatedAt === "number" ? fmt.formatUpdated(Date.now(), turn.updatedAt) : "";
      const turnTokens = fmt.formatTokens(turn.totalTokens);
      const turnCost = Number.isFinite(Number(turn.costUsd)) ? fmt.formatUsd(turn.costUsd) : "";
      rows.push(
        ui.text(
          "• " + (turn.modelID || "antigravity") + (turn.variant ? " (" + turn.variant + ")" : "") + " · " + turnTokens + " tok" + (turnCost ? " · " + turnCost : "") + (when ? " · " + when : ""),
          { size: 12, lineHeight: 18, color: "text-weak", wrap: true }
        )
      );
    }
  }
  return rows;
}

// ---------- Provider ----------

function catalogSummary(env) {
  const state = env.state;
  const status = state.status || {};
  const models = state.catalog && Array.isArray(state.catalog.models) ? state.catalog.models : [];
  const modelCount = typeof status.modelCount === "number" ? status.modelCount : models.length;
  return { status: status, models: models, modelCount: modelCount };
}

function providerContent(env, view, options) {
  const state = env.state;
  const compact = Boolean(options && options.compact);
  const info = catalogSummary(env);
  const rows = [];
  if (!state.loaded && (state.loading || state.refreshing)) {
    rows.push(loadingRow("Reading provider status…"));
  } else {
    rows.push(
      ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
        ui.text("Models", LABEL),
        ui.text(info.modelCount > 0 ? info.modelCount + " available" : "No models discovered yet", { size: 12.5, lineHeight: 18, weight: "medium", color: info.modelCount > 0 ? "text-base" : "status-warning" }),
      ])
    );
    if (!compact && info.models.length > 0) {
      const names = info.models.map((model) => (model && model.name) || (model && model.id) || "").filter(Boolean);
      const shown = names.slice(0, 10);
      rows.push(ui.text(shown.join(" · ") + (names.length > shown.length ? " · +" + (names.length - shown.length) + " more" : ""), SMALL, { selectable: true }));
    }
    const agyVersion = typeof info.status.agyVersion === "string" ? info.status.agyVersion.trim() : "";
    rows.push(
      kv("agy version", agyVersion || "not detected", {
        mono: Boolean(agyVersion),
        size: 11.5,
        lineHeight: 17,
        color: agyVersion ? "text-weak" : "status-warning",
        selectable: true,
      })
    );
    if (info.status.binary) rows.push(kv("agy binary", String(info.status.binary), { mono: true, size: 11.5, lineHeight: 17, color: "text-weak", selectable: true }));
    if (info.status.lastError) {
      rows.push(kv("Last provider error", String(info.status.lastError), { size: 12, lineHeight: 18, color: "status-danger-strong", maxLines: 5, selectable: true }));
    }
  }
  const actions = [
    button(view, state.reloadingModels ? "Reloading models…" : "Reload models", () => env.actions.reloadModels(), {
      key: "reload-models",
      loading: state.reloadingModels === true,
      disabled: state.switching === true || !state.loaded,
    }),
  ];
  if (!compact) {
    actions.push(
      button(view, "Refresh", () => env.actions.refresh(true), {
        key: "provider-refresh",
        loading: state.refreshing === true,
      })
    );
  }
  rows.push(ui.row({ w: "full", gap: 8, align: "center", wrap: true }, actions));
  return rows;
}

// ---------- Orchestrator ----------

function effortLabel(value) {
  const key = String(value == null ? "" : value).trim().toLowerCase();
  const labels = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" };
  return labels[key] || (key ? key.charAt(0).toUpperCase() + key.slice(1) : "");
}

function orchestratorContent(env, view) {
  const state = env.state;
  const payload = state.orchestrator;
  if (!payload || !Array.isArray(payload.candidates)) {
    return [ui.text("Orchestrator settings are unavailable on this OpenCode server.", SMALL)];
  }
  const draft = state.orchestratorDraft || {};
  const candidates = payload.candidates;
  const saving = state.orchestratorSaving === true;
  const current = payload.current || {};
  const modelOptions = candidates.map((candidate) => ({
    value: String(candidate.id),
    label: String(candidate.label || candidate.name || candidate.id),
  }));
  const planner = candidates.find((candidate) => candidate.id === draft.plannerModelID);
  const executor = candidates.find((candidate) => candidate.id === draft.executorModelID);
  const variantsOf = (candidate) => (candidate && Array.isArray(candidate.variants) ? candidate.variants : []);
  const effortOptions = (candidate) =>
    variantsOf(candidate)
      .filter((variant) => variant !== "off" && variant !== "none")
      .map((variant) => ({ value: String(variant), label: effortLabel(variant) }));
  const rows = [];

  rows.push(
    ui.text(
      "Current: Planner " +
        (current.plannerLabel || "not set") +
        "  \u00b7  Executor " +
        (current.executorLabel || "not set"),
      SMALL
    )
  );

  rows.push(
    ui.col({ w: "full", gap: 4 }, [
      ui.text("Planner model", LABEL),
      ui.select({
        key: "orch-planner-model",
        w: "full",
        value: draft.plannerModelID || "",
        placeholder: "Choose planner model",
        options: modelOptions,
        disabled: saving,
        onChange: press(view, (event) => env.actions.draftOrchestrator("plannerModelID", event && event.value)),
      }),
    ])
  );
  if (variantsOf(planner).length > 0) {
    rows.push(
      ui.col({ w: "full", gap: 4 }, [
        ui.text("Planner effort", LABEL),
        ui.select({
          key: "orch-planner-effort",
          w: "full",
          value: draft.plannerEffort || "",
          placeholder: "Choose planner effort",
          options: effortOptions(planner),
          disabled: saving,
          onChange: press(view, (event) => env.actions.draftOrchestrator("plannerEffort", event && event.value)),
        }),
      ])
    );
  }

  rows.push(
    ui.col({ w: "full", gap: 4 }, [
      ui.text("Executor model", LABEL),
      ui.select({
        key: "orch-executor-model",
        w: "full",
        value: draft.executorModelID || "",
        placeholder: "Choose executor model",
        options: modelOptions,
        disabled: saving,
        onChange: press(view, (event) => env.actions.draftOrchestrator("executorModelID", event && event.value)),
      }),
    ])
  );
  if (variantsOf(executor).length > 0) {
    rows.push(
      ui.col({ w: "full", gap: 4 }, [
        ui.text("Executor effort", LABEL),
        ui.select({
          key: "orch-executor-effort",
          w: "full",
          value: draft.executorEffort || "",
          placeholder: "Choose executor effort",
          options: effortOptions(executor),
          disabled: saving,
          onChange: press(view, (event) => env.actions.draftOrchestrator("executorEffort", event && event.value)),
        }),
      ])
    );
  }

  rows.push(
    ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
      button(view, saving ? "Saving." : "Save orchestrator", () => env.actions.saveOrchestrator(), {
        key: "save-orchestrator",
        variant: "primary",
        loading: saving,
        disabled: saving || !draft.plannerModelID || !draft.executorModelID,
      }),
      button(view, "Reset", () => env.actions.resetOrchestratorDraft(), {
        key: "reset-orchestrator",
        variant: "ghost",
        disabled: saving || state.orchestratorDirty !== true,
      }),
    ])
  );
  rows.push(
    ui.text(
      "Writes the standard orchestrator block to Antigravity CLI settings.json (with an .atool.bak backup) and stores it for ATool. OpenCode's Switch Model presets also update this block when selected.",
      SMALL
    )
  );
  return rows;
}

// ---------- Updates ----------

function logTail(content, limit) {
  const lines = String(content || "").split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  return lines.slice(-limit).join("\n");
}

function releaseDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

function updatesContent(env, view) {
  const state = env.state;
  const info = state.updateInfo || {};
  const check = state.updateCheck;
  const busy = state.updateBusy || "";
  const installed = info.installedVersion || info.currentVersion || "";
  const latest = check && check.latestVersion ? check.latestVersion : "";
  const staged = info.stagedVersion || "";
  const availableNotStaged = Boolean(check && check.updateAvailable && latest && staged !== latest);
  const rows = [];

  rows.push(
    ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
      installed ? ui.badge({ text: "Installed v" + installed, variant: "subtle", mono: true }) : null,
      staged ? ui.badge({ text: "v" + staged + " downloaded", variant: "accent" }) : null,
      info.rollbackAvailable ? ui.badge({ text: "Rollback backup ready", variant: "success" }) : null,
      info.previousVersion ? ui.text("Previous v" + info.previousVersion, SMALL) : null,
    ].filter(Boolean))
  );
  if (state.updateMessage) {
    rows.push(
      ui.text(state.updateMessage, { size: 12.5, lineHeight: 18, color: "status-success", wrap: true, weight: "medium" })
    );
  }
  if (staged) {
    rows.push(
      ui.text("v" + staged + " is downloaded and verified. Install it now; reload or restart OpenCode afterwards.", MUTED)
    );
  }
  if (check) {
    if (check.updateAvailable) {
      rows.push(
        ui.text(
          "ATool v" + latest + " is available (you have v" + (check.currentVersion || installed || "?") + ").",
          { size: 13, lineHeight: 19, color: "status-info", wrap: true, weight: "medium" }
        )
      );
      if (check.releaseName) rows.push(ui.text(check.releaseName, MUTED));
    } else {
      rows.push(
        ui.text(
          "Up to date: v" + (check.currentVersion || installed || "?") + " is the latest GitHub release.",
          { size: 12.5, lineHeight: 18, color: "status-success", wrap: true }
        )
      );
    }
  }

  const primary = [];
  if (availableNotStaged) {
    primary.push(
      button(view, "Download v" + latest, () => env.actions.downloadUpdate(), {
        key: "download-update",
        variant: "primary",
        loading: busy === "download",
        disabled: Boolean(busy) && busy !== "download",
      })
    );
  }
  if (staged) {
    primary.push(
      button(view, "Install v" + staged, () => env.actions.installUpdate(), {
        key: "install-update",
        variant: "primary",
        loading: busy === "install",
        disabled: Boolean(busy) && busy !== "install",
      })
    );
  }
  primary.push(
    button(view, state.checkingUpdate ? "Checking." : "Check for updates", () => env.actions.checkForUpdates(), {
      key: "check-updates",
      loading: state.checkingUpdate === true,
      disabled: Boolean(busy),
    })
  );
  rows.push(ui.row({ w: "full", gap: 8, align: "center", wrap: true }, primary));

  const secondary = [
    button(view, Array.isArray(state.releases) ? "Hide release notes" : "Release notes", () => env.actions.toggleReleases(), {
      key: "release-notes",
      variant: "outline",
      loading: busy === "releases",
      disabled: Boolean(busy) && busy !== "releases",
    }),
    button(view, state.updateLog ? "Hide log" : "View log", () => env.actions.toggleUpdateLog(), {
      key: "view-log",
      variant: "ghost",
      loading: busy === "log",
      disabled: Boolean(busy) && busy !== "log",
    }),
    button(view, "ATool releases", () => env.actions.openUrl("https://github.com/jx-0-rx/ATool/releases"), {
      key: "view-releases",
      variant: "ghost",
    }),
  ];
  if (info.rollbackAvailable) {
    secondary.push(
      button(
        view,
        info.previousVersion ? "Roll back to v" + info.previousVersion : "Roll back update",
        () => env.actions.rollbackUpdate(),
        {
          key: "rollback-update",
          variant: "outline",
          loading: busy === "rollback",
          disabled: Boolean(busy) && busy !== "rollback",
        }
      )
    );
  }
  if (check && check.releaseUrl) {
    secondary.push(
      button(view, "Open release on GitHub", () => env.actions.openUrl(check.releaseUrl), {
        key: "open-release",
        variant: "ghost",
      })
    );
  }
  rows.push(ui.row({ w: "full", gap: 8, align: "center", wrap: true }, secondary));

  if (Array.isArray(state.releases)) {
    if (state.releases.length === 0) {
      rows.push(ui.text("No published releases were returned by GitHub.", MUTED));
    } else {
      const releaseRows = state.releases.slice(0, 6).map((release) => {
        const tag = String(release.tag || release.version || "");
        const selected = state.selectedRelease === tag;
        return ui.row(
          {
            key: "release-row-" + tag,
            role: "button",
            w: "full",
            pl: 8,
            pr: 8,
            pt: 6,
            pb: 6,
            gap: 8,
            align: "center",
            justify: "between",
            radius: 8,
            hover: "surface-hover",
            press: "surface-press",
            fill: selected ? "surface-selected" : undefined,
            onPress: press(view, () => env.actions.selectRelease(tag)),
          },
          [
            ui.text("v" + String(release.version || tag).replace(/^v/, ""), {
              size: 12.5,
              lineHeight: 18,
              weight: "medium",
              color: "text-strong",
            }),
            ui.text(
              [releaseDate(release.publishedAt), release.prerelease ? "pre-release" : ""].filter(Boolean).join(" \u00b7 "),
              SMALL
            ),
          ]
        );
      });
      rows.push(ui.col({ w: "full", gap: 2 }, releaseRows));
      const picked = state.releases.find(
        (release) => String(release.tag || release.version || "") === state.selectedRelease
      );
      if (picked) {
        if (picked.name) {
          rows.push(ui.text(String(picked.name), { size: 12.5, lineHeight: 18, weight: "medium", color: "text-strong", wrap: true }));
        }
        const notes = String(picked.notes || "").trim();
        rows.push(
          ui.box(
            { w: "full", maxH: 190, scrollY: true, fill: "surface-2", radius: 8, pad: 8 },
            [ui.text(notes ? notes.slice(0, 2500) : "No release notes for this release.", { size: 12, lineHeight: 18, color: "text-base", wrap: true })]
          )
        );
        if (picked.url) {
          rows.push(
            ui.row({ w: "full", gap: 8, wrap: true }, [
              button(view, "Open on GitHub", () => env.actions.openUrl(picked.url), {
                key: "open-picked-release",
                variant: "ghost",
              }),
            ])
          );
        }
      }
    }
  }

  if (state.updateLog) {
    rows.push(
      ui.col({ w: "full", gap: 6 }, [
        ui.row({ w: "full", gap: 8, align: "center", justify: "between", wrap: true }, [
          ui.text(state.updateLog.path || "ATool log", { size: 11.5, lineHeight: 17, color: "text-weak", wrap: true, mono: true, shrink: true }),
          button(view, "Open log file", () => env.actions.openUpdateLog(), {
            key: "open-log-file",
            variant: "ghost",
          }),
        ]),
        ui.box(
          { w: "full", maxH: 170, scrollY: true, fill: "surface-2", radius: 8, pad: 8 },
          [
            ui.text(logTail(state.updateLog.content, 14) || "(log is empty)", {
              size: 11,
              lineHeight: 16,
              mono: true,
              color: "text-base",
              wrap: true,
            }),
          ]
        ),
      ])
    );
  }

  rows.push(ui.divider({ w: "full" }));
  rows.push(
    ui.col({ w: "full", gap: 6 }, [
      ui.text(
        "Uninstall removes the Antigravity provider, companion plugin, Desktop GUI link, Antigravity bridge plugin and ATool data files from this machine.",
        SMALL
      ),
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        button(view, "Uninstall ATool", () => env.actions.uninstallAtool(), {
          key: "uninstall-atool",
          variant: "danger",
          loading: busy === "uninstall",
          disabled: Boolean(busy) && busy !== "uninstall",
        }),
      ]),
    ])
  );
  return rows;
}


// ---------- Titlebar and composer pill summaries ----------

function titlebarView(env) {
  const state = env.state;
  const prefs = prefsOf(env);
  if (!prefs.showTitlebar) return null;
  const summary = usageSummary(env);
  const task = fmt.describeTaskState(state.taskMode);
  const effective = task && task.active ? task.effective : state.mode;
  const mode = fmt.modeLabel(effective);
  const primary = summary.primary;
  const percent = primary ? Math.round(primary.remainingPercent) + "%" : "";
  const content = prefs.titlebarContent === "mode" || prefs.titlebarContent === "quota" ? prefs.titlebarContent : "both";
  let label;
  if (content === "mode") {
    label = mode + (task && task.active ? " task" : "");
  } else if (content === "quota") {
    label = percent || mode + (task && task.active ? " task" : "");
  } else {
    label = mode;
    if (task && task.active) label += " task";
    if (primary) label += " · " + percent;
  }
  const busy = state.switching === true || (!state.loaded && (state.loading || state.refreshing));
  const flip = task && task.active ? "flip the task plan" : "switch to " + (effective === "acp" ? "Direct" : "ACP");
  let title;
  if (state.error && !state.loaded) {
    title = "ATool — " + state.error + ". Click to retry.";
  } else if (primary) {
    title = "ATool — " + mode + " mode" + (task && task.active ? " (task plan: " + task.planLabel + ")" : "") + ". " + primary.label + " quota: " + primary.remainingLabel + " available, " + primary.usedLabel + " used" + (primary.resetLabel ? " (" + primary.resetLabel.toLowerCase() + ")" : "") + ". Click to " + flip + ".";
  } else {
    title = "ATool — " + mode + " mode. Click to " + flip + ".";
  }
  return { label: label, title: title, icon: "atool", busy: busy };
}

function pillView(env) {
  const state = env.state;
  const prefs = prefsOf(env);
  if (prefs.composerPlacement !== "above") return null;
  const summary = usageSummary(env);
  const task = fmt.describeTaskState(state.taskMode);
  const effective = task && task.active ? task.effective : state.mode;
  const mode = fmt.modeLabel(effective);
  const primary = summary.primary;
  const percent = primary ? Math.round(primary.remainingPercent) + "%" : "";
  const content =
    prefs.pillContent === "icon" || prefs.pillContent === "compact" || prefs.pillContent === "quota"
      ? prefs.pillContent
      : "full";
  const taskSuffix = task && task.active ? " · task" : "";
  let label;
  if (content === "icon") {
    label = "";
  } else if (content === "quota") {
    label = percent || "ATool";
  } else if (content === "compact") {
    label = mode + (percent ? " · " + percent : "") + taskSuffix;
  } else {
    label = "ATool · " + mode + (percent ? " · " + percent : "") + taskSuffix;
  }
  return {
    label: label,
    icon: "atool",
    tone: effective === "acp" ? "warning" : "accent",
    title: "ATool mode and limits",
  };
}

function composerToolbar(env, view, props) {
  const state = env.state;
  const prefs = prefsOf(env);
  if (prefs.composerPlacement !== "inside") return null;
  const summary = usageSummary(env);
  const task = fmt.describeTaskState(state.taskMode);
  const effective = task && task.active ? task.effective : state.mode;
  const mode = fmt.modeLabel(effective);
  const primary = summary.primary;
  const percent = primary ? Math.round(primary.remainingPercent) + "%" : "";
  const content =
    prefs.pillContent === "icon" || prefs.pillContent === "compact" || prefs.pillContent === "quota"
      ? prefs.pillContent
      : "full";
  const taskSuffix = task && task.active ? " · task" : "";
  let label;
  if (content === "icon") {
    label = "";
  } else if (content === "quota") {
    label = percent || "Quota";
  } else if (content === "compact") {
    label = mode + (task && task.active ? " task" : "");
  } else {
    label = mode + (percent ? " · " + percent : "") + taskSuffix;
  }
  const help =
    "ATool · " +
    mode +
    (task && task.active ? " task" : "") +
    (percent ? " · " + percent + " left" : "") +
    " — click for limits, session usage and mode";
  return ui.row(
    {
      key: "atool-composer-button",
      role: "button",
      label: "ATool " + (label || mode + (percent ? " " + percent : "")),
      help: help,
      h: 26,
      pl: 6,
      pr: label ? 8 : 6,
      gap: 5,
      radius: 6,
      align: "center",
      hover: "surface-hover",
      press: "surface-press",
      onPress: press(view, () => env.actions.toggleMenu()),
    },
    [
      ui.icon("atool", { size: 14, color: "text-strong" }),
      label
        ? ui.text(label, { size: 12.5, lineHeight: 18, weight: "medium", color: "text-base" })
        : null,
    ].filter(Boolean)
  );
}

// ---------- Popover menu (composer pill) ----------

function pillMenu(env, view, props, framed) {
  const state = env.state;
  const compactDensity = isCompactDensity(env);
  const framedCard = framed !== false;
  const task = fmt.describeTaskState(state.taskMode);
  const effective = task && task.active ? task.effective : state.mode;
  const children = [];
  const banner = errorBanner(env, view);
  if (banner) children.push(banner);
  if (!state.loaded && (state.loading || state.refreshing)) children.push(loadingRow("Reading Antigravity limits…"));

  children.push(
    ui.col({ w: "full", gap: compactDensity ? 6 : 8 }, [
      ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
        ui.row({ gap: 8, align: "center" }, [
          ui.icon("atool", { size: 16, color: "accent" }),
          ui.text("ATool", { size: 14, lineHeight: 20, weight: "semibold", color: "text-strong" }),
          ui.badge({ text: fmt.modeLabel(effective), variant: effective === "acp" ? "warning" : "accent" }),
        ]),
        state.lastUpdated ? ui.text("Updated " + fmt.formatUpdated(Date.now(), state.lastUpdated), SMALL) : null,
      ].filter(Boolean)),
      modeControls(env, view, { disabled: !state.loaded, compact: true }),
    ])
  );

  children.push(ui.divider({ w: "full" }));

  const quota = quotaContent(env, { compact: true });
  if (quota.length > 0) {
    children.push(ui.col({ w: "full", gap: compactDensity ? 6 : 8 }, [
      ui.text("LIMITS & QUOTA", LABEL),
      ...quota,
    ]));
  }
  if (state.status && state.status.lastError) {
    children.push(ui.text("Provider error: " + state.status.lastError, { size: 12, lineHeight: 18, color: "status-danger-strong", wrap: true, maxLines: 2 }));
  }

  children.push(ui.divider({ w: "full" }));
  const footer = [
    button(view, state.refreshing ? "Refreshing…" : "Refresh", () => env.actions.refresh(true), {
      key: "pill-refresh",
      loading: state.refreshing === true,
      variant: "outline",
    }),
  ];
  if (env.hasSession()) {
    footer.push(button(view, "Open panel", () => env.actions.openPanel(), { key: "pill-panel", variant: "primary" }));
  }
  footer.push(button(view, "Settings", () => env.actions.openSettings(), { key: "pill-settings", variant: "ghost" }));
  children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, footer));

  const rootProps = framedCard
    ? {
        key: "atool-pill-menu",
        w: "full",
        gap: compactDensity ? 6 : 8,
        pad: compactDensity ? 10 : 12,
        fill: "bg-base",
        border: "border-weak",
        radius: 12,
        shadow: "floating",
      }
    : {
        key: "atool-pill-menu",
        w: "full",
        gap: compactDensity ? 6 : 8,
        pt: 4,
        px: 8,
        pb: compactDensity ? 6 : 8,
      };
  return ui.col(rootProps, children);
}

// ---------- Panel ----------

function panelHeader(env, view, title) {
  const state = env.state;
  const info = state.updateInfo || {};
  const version = info.installedVersion || info.currentVersion || "";
  const updated = state.lastUpdated ? "Updated " + fmt.formatUpdated(Date.now(), state.lastUpdated) : "";
  return ui.row({ w: "full", justify: "between", align: "center", gap: 10, wrap: true }, [
    ui.row({ gap: 10, align: "center", grow: 1, shrink: true, wrap: true }, [
      logoMark(34),
      ui.col({ gap: 1, shrink: true }, [
        ui.row({ gap: 8, align: "center", wrap: true }, [
          ui.text(title, { size: 18, lineHeight: 24, weight: "semibold", color: "text-strong" }),
          version ? ui.badge({ text: "v" + version, variant: "subtle", mono: true }) : null,
          statusBadge(env),
        ].filter(Boolean)),
        ui.text("OpenCode, Antigravity, Claude Code and Codex - shared models and conversations.", MUTED),
      ]),
    ]),
    ui.row({ gap: 8, align: "center", wrap: true }, [
      updated ? ui.text(updated, SMALL) : null,
      button(view, "Refresh", () => env.actions.refresh(true), {
        key: "panel-refresh",
        loading: state.refreshing === true,
        variant: "outline",
      }),
    ].filter(Boolean)),
  ]);
}

function panel(env, view, props) {
  const state = env.state;
  const prefs = prefsOf(env);
  const compact = prefs.density === "compact";
  const effective = effectiveMode(env);
  const children = [
    panelHeader(env, view, "ATool"),
    errorBanner(env, view),
    sectionCard(
      env,
      "Execution mode",
      "Switch between ACP (default, official agy acp) and Direct (opt-in OpenCode harness).",
      ui.badge({ text: fmt.modeLabel(effective), variant: effective === "acp" ? "warning" : "accent" }),
      [modeControls(env, view, { disabled: !state.loaded })]
    ),
    sectionCard(
      env,
      "Task plan",
      "Assign a transport plan to this session or to the next new task.",
      fmt.describeTaskState(state.taskMode)
        ? ui.badge({
            text: fmt.describeTaskState(state.taskMode).planLabel || fmt.describeTaskState(state.taskMode).pendingLabel,
            variant: "warning",
          })
        : null,
      [taskPlanControls(env, view)]
    ),
    sectionCard(
      env,
      "Antigravity sessions",
      "Import conversations and mirror live Antigravity sessions into OpenCode.",
      state.sync && state.sync.enabled
        ? ui.badge({ text: "Sync: " + syncScopeText(state.sync.scope), variant: "success" })
        : ui.badge({ text: "Sync off", variant: "subtle" }),
      antigravitySessionsContent(env, view)
    ),
    sectionCard(
      env,
      "Limits & quota",
      "Available and consumed limits reported by Antigravity for this account.",
      summaryBadge(env),
      quotaContent(env, { compact: false })
    ),
  ];
  if (props && props.sessionId && prefs.showPanelSession !== false) {
    children.push(
      sectionCard(
        env,
        "This session",
        "Context, tokens, cache and equivalent API cost for the open session.",
        null,
        sessionContent(env, props.sessionId, { compact: compact })
      )
    );
  }
  if (prefs.showPanelProvider !== false) {
    children.push(
      sectionCard(env, "Provider status", "Model catalog, agy version and runtime used by ATool.", null, providerContent(env, view))
    );
  }
  children.push(
    sectionCard(
      env,
      "Orchestrator",
      "Planner and executor models for Antigravity's orchestrator.",
      state.orchestrator && state.orchestrator.current && state.orchestrator.current.plannerLabel
        ? ui.badge({ text: "Configured", variant: "success" })
        : ui.badge({ text: "Not set", variant: "subtle" }),
      orchestratorContent(env, view)
    )
  );
  if (prefs.showPanelUpdates !== false) {
    children.push(
      sectionCard(env, "Updates", "Installed build, staged downloads and GitHub releases.", null, updatesContent(env, view))
    );
  }
  children.push(
    ui.text("ATool is an unofficial community project, not affiliated with Google or OpenCode.", SMALL)
  );
  return ui.col(
    { w: "full", h: "full", fill: "bg-base", scrollY: true, pad: compact ? 12 : 16, gap: compact ? 8 : 12 },
    children.filter(Boolean)
  );
}

function summaryBadge(env) {
  const summary = usageSummary(env);
  const primary = summary.primary;
  if (!primary) return env.state.loaded ? ui.badge({ text: "No quota data", variant: "subtle" }) : null;
  return ui.badge({ text: primary.remainingLabel + " " + primary.label.toLowerCase() + " left", variant: primary.tone === "success" ? "success" : primary.tone });
}

// ---------- Home card ----------

function homeCard(env, view) {
  const state = env.state;
  const prefs = prefsOf(env);
  if (!prefs.showHomeCard) return null;
  const compact = prefs.density === "compact";
  const summary = usageSummary(env);
  const info = state.updateInfo || {};
  const version = info.installedVersion || info.currentVersion || "";
  const effective = state.mode;
  const children = [];
  children.push(
    ui.row({ w: "full", justify: "between", align: "center", gap: compact ? 8 : 10, wrap: true }, [
      ui.row({ gap: 10, align: "center", shrink: true }, [
        logoMark(compact ? 32 : 36),
        ui.col({ gap: 1, shrink: true }, [
          ui.row({ gap: 8, align: "center", wrap: true }, [
            ui.text("ATool", { size: 16, lineHeight: 22, weight: "semibold", color: "text-strong" }),
            version ? ui.badge({ text: "v" + version, variant: "subtle", mono: true }) : null,
            state.status && typeof state.status.agyVersion === "string" && state.status.agyVersion.trim()
              ? ui.badge({ text: "agy " + state.status.agyVersion.trim(), variant: "subtle", mono: true })
              : null,
            ui.badge({ text: fmt.modeLabel(effective), variant: effective === "acp" ? "warning" : "accent" }),
            statusBadge(env),
          ].filter(Boolean)),
          ui.text("OpenCode, Antigravity, Claude Code and Codex - shared models and conversations.", MUTED),
        ]),
      ]),
      ui.row({ gap: 8, align: "center", wrap: true }, [
        state.lastUpdated ? ui.text("Updated " + fmt.formatUpdated(Date.now(), state.lastUpdated), SMALL) : null,
        button(view, "Refresh", () => env.actions.refresh(true), { key: "home-refresh", loading: state.refreshing === true }),
      ].filter(Boolean)),
    ])
  );
  if (!compact) {
    children.push(
      ui.text(
        "Use /use in Claude Code, the Claude app, Remote Control and Antigravity; add Antigravity and OpenCode models to the Codex app; switch Antigravity's Providers panel to All providers; share conversations and quota visibility across OpenCode, Claude Code, Codex and Antigravity. Node.js 18+ is the only hard requirement; agy is optional.",
        BODY
      )
    );
  }
  const banner = errorBanner(env, view);
  if (banner) children.push(banner);
  if (!state.usage && (state.loading || state.refreshing)) {
    children.push(loadingRow("Reading Antigravity limits…"));
  } else if (summary.groups.length === 0) {
    children.push(ui.text(state.loaded ? "No active Antigravity quota buckets were reported for this account." : "Limits will appear once OpenCode connects to the ATool server plugin.", MUTED));
  } else {
    const minis = [];
    const buckets = [];
    for (const group of summary.groups) {
      for (const bucket of group.buckets) buckets.push({ group: group.name, bucket: bucket });
    }
    for (const item of buckets.slice(0, 4)) {
      const b = item.bucket;
      minis.push(
        ui.col(miniCardStyle(env), [
          summary.groups.length > 1
            ? ui.text(item.group, { size: 10.5, lineHeight: 15, weight: "medium", color: "text-weak" })
            : null,
          ui.row({ w: "full", justify: "between", align: "center", gap: 6, wrap: true }, [
            ui.text(b.label, { size: 12.5, lineHeight: 18, weight: "medium", color: "text-strong" }),
            b.resetLabel ? ui.text(b.resetLabel, { size: 11, lineHeight: 16, color: "text-weak" }) : null,
          ].filter(Boolean)),
          ui.row({ w: "full", justify: "between", align: "center", gap: 6, wrap: true }, [
            ui.metric({ value: b.remainingPercent, text: b.remainingLabel + " left", size: 15, weight: "semibold", color: b.toneColor }),
            ui.text(b.usedLabel + " used", { size: 12, lineHeight: 18, color: "text-weak" }),
          ]),
          ui.progressBar({ w: "full", value: Math.round(b.remainingPercent * 10) / 10, max: 100, tone: b.tone, height: 6, label: b.label + " available quota" }),
        ].filter(Boolean))
      );
    }
    children.push(ui.row({ w: "full", gap: compact ? 8 : 10, wrap: true, align: "stretch" }, minis));
    const unavailable = fmt.unavailableSummary(summary.unavailable);
    if (unavailable && prefs.showDisabledBuckets !== false) {
      children.push(ui.text("Quota buckets disabled on this plan: " + unavailable + ".", SMALL));
    }
  }
  children.push(ui.divider({ w: "full" }));
  children.push(
    ui.row({ w: "full", justify: "between", align: "center", gap: 8, wrap: true }, [
      modeButtons(env, view, { disabled: !state.loaded }),
      ui.row({ gap: 6, align: "center", wrap: true }, [
        button(view, "Reload models", () => env.actions.reloadModels(), { key: "home-reload", loading: state.reloadingModels === true, variant: "ghost" }),
        button(view, "Settings", () => env.actions.openSettings(), { key: "home-settings", variant: "outline" }),
        button(view, "★ Star ATool", () => env.actions.openUrl("https://github.com/jx-0-rx/ATool"), { key: "home-star", variant: "ghost" }),
        button(view, "Docs", () => env.actions.openUrl("https://jx-0-rx.github.io/ATool/"), { key: "home-docs", variant: "ghost" }),
      ]),
    ])
  );
  return ui.col(
    {
      key: "atool-home-card",
      w: "full",
      fill: "surface-1",
      border: "border-weak",
      radius: 14,
      pad: compact ? 12 : 16,
      gap: compact ? 8 : 12,
    },
    children
  );
}

// ---------- Settings page ----------

function settingSwitchRow(env, view, id, title, description, key) {
  return ui.settingsRow(
    { id: id, title: title, description: description },
    ui.switch({
      key: "pref-" + key,
      label: title,
      checked: env.state.prefs[key] === true,
      onChange: press(view, (event) => env.actions.setPref(key, event && event.checked === true)),
    })
  );
}

function settingChoiceRow(env, view, id, title, description, key, options) {
  const items = options.map((option) => ({ id: String(option.value), label: option.label }));
  return ui.settingsRow(
    { id: id, title: title, description: description },
    ui.segmented({
      key: "pref-" + key,
      items: items,
      value: String(env.state.prefs[key]),
      showLabels: true,
      onChange: press(view, (event) => env.actions.setPref(key, event && event.value)),
    })
  );
}

function settingsPage(env, view) {
  const state = env.state;
  const prefs = prefsOf(env);
  const info = state.updateInfo || {};
  const version = info.installedVersion || info.currentVersion || "";
  const effective = effectiveMode(env);
  const children = [];
  children.push(panelHeader(env, view, "ATool settings"));
  const banner = errorBanner(env, view);
  if (banner) children.push(banner);

  children.push(
    sectionCard(
      env,
      "Execution mode",
      "ACP (default) runs the unmodified agy acp agent loop. Direct (opt-in, non-ToS caveat) keeps OpenCode's harness, tools, MCP, plans and context.",
      ui.badge({ text: fmt.modeLabel(effective), variant: effective === "acp" ? "warning" : "accent" }),
      [modeControls(env, view, { disabled: !state.loaded })]
    )
  );

  children.push(
    ui.settingsList({ key: "atool-desktop-list", title: "Desktop integration" }, [
      settingSwitchRow(env, view, "atool-show-titlebar", "Titlebar status", "Show the ATool pill in the titlebar. Click it to switch Direct/ACP or flip the active task plan.", "showTitlebar"),
      settingChoiceRow(env, view, "atool-titlebar-content", "Titlebar content", "What the titlebar pill shows: mode and quota, mode only, or quota only.", "titlebarContent", [
        { value: "both", label: "Both" },
        { value: "mode", label: "Mode" },
        { value: "quota", label: "Quota" },
      ]),
      settingChoiceRow(env, view, "atool-composer-placement", "Composer control", "Above shows the classic ATool pill above the composer; Inside puts the control in the composer toolbar next to the model picker; Hidden removes it.", "composerPlacement", [
        { value: "above", label: "Above" },
        { value: "inside", label: "Inside" },
        { value: "hidden", label: "Hidden" },
      ]),
      settingChoiceRow(env, view, "atool-pill-content", "Composer pill content", "Full shows mode and quota; Compact shows mode only; Quota shows only the remaining percentage; Icon shows just the ATool mark.", "pillContent", [
        { value: "full", label: "Full" },
        { value: "compact", label: "Compact" },
        { value: "quota", label: "Quota" },
        { value: "icon", label: "Icon" },
      ]),
      settingSwitchRow(env, view, "atool-show-home-card", "Home welcome card", "Show the ATool welcome and limits card on the Home screen.", "showHomeCard"),
      settingChoiceRow(env, view, "atool-density", "Layout density", "Compact tightens spacing, hides the Home intro paragraph and hides recent turns in the panel.", "density", [
        { value: "comfortable", label: "Comfortable" },
        { value: "compact", label: "Compact" },
      ]),
    ])
  );

  children.push(
    ui.settingsList({ key: "atool-quota-list", title: "Quota display" }, [
      settingChoiceRow(env, view, "atool-quota-metric", "Primary quota metric", "Which quota bucket drives the titlebar, composer pill and Home summary. All buckets stay visible in the popover and panel.", "quotaMetric", [
        { value: "weekly", label: "Weekly" },
        { value: "fiveHour", label: "5-hour" },
        { value: "lowest", label: "Lowest" },
      ]),
      settingChoiceRow(env, view, "atool-quota-precision", "Quota precision", "Show quota percentages with one decimal or rounded to whole numbers.", "quotaPrecision", [
        { value: "one", label: "1 decimal" },
        { value: "whole", label: "Whole" },
      ]),
      settingSwitchRow(env, view, "atool-show-disabled-buckets", "Disabled buckets", "List quota buckets that are disabled on the current plan below the quota bars.", "showDisabledBuckets"),
    ])
  );

  children.push(
    ui.settingsList({ key: "atool-refresh-list", title: "Refresh" }, [
      settingSwitchRow(env, view, "atool-auto-refresh", "Auto-refresh", "Refresh limits and provider status on a timer and after turns finish.", "autoRefresh"),
      settingChoiceRow(env, view, "atool-refresh-interval", "Refresh interval", "How often auto-refresh re-reads limits and provider status.", "refreshIntervalSec", [
        { value: "15", label: "15s" },
        { value: "30", label: "30s" },
        { value: "60", label: "60s" },
        { value: "120", label: "2m" },
        { value: "300", label: "5m" },
      ]),
    ])
  );

  children.push(
    ui.settingsList({ key: "atool-panel-list", title: "ATool panel" }, [
      settingSwitchRow(env, view, "atool-panel-session", "This session", "Show the open session's model, context, tokens, cache and equivalent API cost in the panel.", "showPanelSession"),
      settingSwitchRow(env, view, "atool-panel-provider", "Provider status", "Show the model catalog, agy version/binary and Reload models controls in the panel.", "showPanelProvider"),
      settingSwitchRow(env, view, "atool-panel-updates", "Updates", "Show installed version, rollback backup and GitHub release checks in the panel.", "showPanelUpdates"),
    ])
  );

  children.push(
    sectionCard(
      env,
      "Limits & quota",
      "Available and consumed limits reported by Antigravity for this account.",
      summaryBadge(env),
      quotaContent(env, { compact: false })
    )
  );
  children.push(
    sectionCard(env, "Provider status", "Model catalog, agy version and runtime used by ATool.", null, providerContent(env, view, { compact: true }))
  );
  children.push(
    sectionCard(env, "Updates", "Installed build, staged downloads and GitHub releases.", null, updatesContent(env, view))
  );
  children.push(
    ui.col({ w: "full", gap: 8 }, [
      ui.text("About ATool", H2),
      ui.text(
        "ATool is an unofficial local Google Antigravity integration for OpenCode V2: a provider runtime plus companion plugin. Version " + (version || "unknown") + " · MIT license.",
        MUTED
      ),
      ui.row({ w: "full", gap: 8, wrap: true }, [
        button(view, "Documentation", () => env.actions.openUrl("https://jx-0-rx.github.io/ATool/"), { key: "settings-docs" }),
        button(view, "GitHub repository", () => env.actions.openUrl("https://github.com/jx-0-rx/ATool"), { key: "settings-github", variant: "ghost" }),
        button(view, "Open provider panel", () => env.actions.openPanel(), { key: "settings-panel", variant: "ghost", disabled: !env.hasSession() }),
      ]),
    ])
  );
  return ui.col({ key: "atool-settings-page", w: "full", gap: isCompactDensity(env) ? 12 : 16 }, children);
}

module.exports = {
  titlebarView: titlebarView,
  pillView: pillView,
  composerToolbar: composerToolbar,
  pillMenu: pillMenu,
  panel: panel,
  homeCard: homeCard,
  settingsPage: settingsPage,
};
