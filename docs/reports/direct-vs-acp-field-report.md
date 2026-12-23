# ATool field report: Direct vs ACP quota efficiency and ban-risk research

- **Date:** 2026-12-22
- **Models used in the quota field test:** Gemini 4 Neon (XHigh)
- **Transports compared:** Direct (OpenCode agent loop) vs ACP (`agy acp`)
- **Type:** single-run field observation plus community ban-report research and a code-risk audit, not a controlled benchmark
- **Compliance note:** ACP mode (`agy acp`) is the ToS-supported route. Direct mode is not ToS-compliant while it uses Antigravity OAuth credentials from OpenCode's own agent loop. See the README's [Terms of Service and Direct mode](../../README.md#terms-of-service-and-direct-mode) section.

## Summary

Two real web-research runs were compared on the same account with Gemini 4 Neon (XHigh). The Direct-mode run was a much heavier version of the research task, yet it finished faster and consumed a much smaller share of both the 5-hour and weekly quotas.

| Run | Workload | Wall time | 5-hour quota used | Weekly quota used |
| --- | --- | ---: | ---: | ---: |
| ACP (`agy acp`) | 1,144 threads covering the last 5 days, 1 platform, 1 forum | 46 min | 73% | ~19% |
| Direct (OpenCode loop) | 12,728 threads covering the last 13 months across 10 platforms, 32 expanded megathreads, and 200 full post bodies downloaded and classified | 32 min | 15% | 3% |

The "15x larger" description is an estimate of the difference in scope between the two runs (source coverage and volume), not a controlled normalized metric.

The same research also inspected reported Antigravity account bans across official Google forums, GitHub issue trackers, Reddit, Hacker News and X. Its main caution is important: **raw forum counts are not the same as per-account risk**. Official and ToS-compliant users are a large share of recent public ban reports, sometimes the majority, while unofficial Direct/OAuth clients are repeatedly reported as having high hit rates per account. There are no reliable exposure denominators for either population, so neither the reported counts nor the audit can measure the true per-account ban probability of following or violating the ToS. Direct mode also leaves several code-level fingerprints that ACP does not. The expanded findings and audit notes are below.

## Operational reality vs. expectations

The research does not support treating the ToS as a deterministic ban rule, nor treating "it runs through my Google account" as a technical shield. The practical picture is an automated, noisy enforcement system driven by behavioral and payload signals, timing, scale and distribution as much as by the text of the terms.

| Expectation | What the research found | Practical implication |
| --- | --- | --- |
| ToS-compliant use is safe; violating the ToS means an immediate ban. | Enforcement operates on two clocks: real-time behavioral triggers (OAuth extraction, obvious third-party harness prompt strings, retry storms, account switching/pooling, 24/7 quota polling) and delayed asynchronous or batch sweeps (reported `200 OK` runs followed by `403 TOS_VIOLATION` around 20 minutes later, or a single-account test banned in 45 minutes with zero preceding 429s). | A clean Direct run can survive days, weeks or months; clean-looking official/ACP runs can still be caught by delayed waves or false positives. Neither direction is deterministic. |
| Official or ToS-compliant users are rarely banned, so public raw counts should favor unofficial clients. | In the Dec 17-22 stratified forum sample, official clients and integrations described as ToS-compliant were 52.8% of known-usage ban reports vs 47.2% for unofficial third-party clients; before December unofficial clients were the majority (61.8%-64.1%). Reported official/compliant false positives include day-1/zero-usage bans, VPN/IP or device cascades, multi-PC/account switching, content classifiers, official tool names such as `apply_patch`, quota monitors, and permitted `agy acp`/`agy -p`/Ultra-pilot use. | Following the ToS does not make an account immune. Recent raw reports even show compliant users as a majority, which is why ban statistics cannot be used as proof that Direct is safer or more dangerous per account. |
| "ATool uses the official client, so blocking it would break thousands of official clients; therefore Google will not act against it." | ATool Direct reuses the real current unified OAuth client ID, the keychain session, the installed CLI version and embedded `cl`, and one account without retry storms. That removes the noisy-proxy triggers that cause many instant bans. But Direct does **not** run the official client: it makes its own Node/Bun HTTP requests with OpenCode's system instruction and tools. ACP is the path that actually runs unmodified `agy acp`. | Reusing official identity reduces immediate detection and makes a crude blanket block based only on client ID costly to Google. It is a practical delay, not compliance or immunity: targeted enforcement can match Direct-only fingerprints without touching official clients, and client ID/version/attestation changes can break Direct while official `agy` updates. |
| Google has to ban all users of the official client ID to target Direct. | The audit identifies signals that distinguish Direct from real `agy`: `host_path=capture/1.0` and `datacollection_opt_in=false` in the hardcoded User-Agent, OpenCode `systemInstruction`/tool declarations, raw Node/Bun TLS/HTTP2 with no lifecycle handshake, hardcoded project `aicode-consumers`, and `skip_thought_signature_validator` fallback. | Google can filter or sweep on those differential signals with little impact on ordinary official clients. Conversely, thousands of official false positives are already reported without any deliberate block on the official client ID. |
| "I only use my own Google login and do not deceive anyone, so the terms do not apply." | The terms focus on the architecture: extracting Antigravity credentials/entitlements for use outside the official runtime (Section 6(a)) and repurposing the harness as a raw model proxy for an external agent loop (Section 6(b)). The audit also found captured-traffic artifacts (`host_path=capture/1.0`) that resemble client spoofing. | Good intent or using your own account does not change the terms analysis. Google's forum statements also say renaming tools or rewriting prompts to work around checks still breaches the terms. The compliance conclusion is a terms/code reading, not a claim about how often Google enforces it. |
| Official/compliant users must have a lower ban probability per account than Direct users. | The data has no reliable exposure denominators for official vs unofficial populations, is self-reported and has large unspecified shares; different subsets give different recent splits. Cross-platform trackers (FeedbackBench, antigravityban.com, GitHub issues) show both widespread official false positives and repeated high-hit-rate reports for unofficial OAuth shims, but these are not controlled rates. | It is not established that following the ToS raises or lowers an individual account's ban odds. The audit's qualitative ranking (fewest added signals for official clients/official API key, most added signals for Direct) reflects technical exposure, not measured probability. |
| Switching from Direct to ACP eliminates the risk. | ACP runs the unmodified official harness through a supported interface, so it removes the Direct OAuth-extraction/raw-proxy pattern. However, the research also documents permitted `agy acp`, `agy -p`, custom-agent and Ultra-pilot users receiving automated bans, and ATool's default ACP path still performs the keychain OAuth metadata call and 60-second idle quota polling unless disabled. | ACP is the supported route and has fewer added signals, but it is not zero risk: official false positives remain, and hardening (metadata off, idle polling off) reduces avoidable exposure. An official Gemini API key (AI Studio / Vertex AI) is the only option that avoids the `cloudcode-pa` enforcement surface entirely. |
| Enforcement will always follow the same rules over time. | Community reports show enforcement waves and changing behavior across November-December 2026 (a 16x November surge, changes around the December terms rewrite and Ultra pilot, repeated account bans, broken/lengthy appeals). Detectability is a moving target; Google does not publish classifier criteria or give binding pre-approval for custom architectures. | Direct's current ability to run is not a stable guarantee. Distribution, detector tuning, API changes and batch sweeps can change the outcome without any change in ATool's code. |

Operational bottom line: official/compliant users are not protected by a deterministic rule, and Direct is not protected by borrowing the official client identity. Public reports do not measure per-account risk; they show an asymmetric, noisy system where official users face real false-positive risk and Direct carries additional identifiable technical exposure and a weaker appeal position. This is why the report separates compliance, qualitative signal exposure and unknown per-account probability.

## Trivial prompt comparison

With no skills or MCPs enabled, a simple `Hi` prompt consumed:

| Client / mode | 5-hour quota used |
| --- | ---: |
| ACP mode (`agy acp` running underneath) | ~0.1% |
| Antigravity 2.0 app | ~0.2% |

This is a single observation; actual percentages depend on model, reasoning effort, account state and quota history.

## Why Direct was more quota-efficient

The lower quota use in Direct mode is consistent with how OpenCode's prefix caching interacts with ATool:

- In Direct mode, OpenCode owns the system prompt, tool declarations, conversation prefix and compaction. ATool keeps tool declaration ordering deterministic and normalizes schemas so the cached prompt prefix stays stable across tool steps.
- Cached prompt tokens are reused across the many steps of a long research loop instead of being processed and billed as fresh input on every turn.
- ACP mode runs `agy acp`'s own agent loop, system prompt, tool policy and context management, so OpenCode's harness-level prefix caching does not apply in the same way.

The difference compounds on long, tool-heavy workloads: the Direct run performed roughly 15x more source work while using about one fifth of the 5-hour quota and roughly one sixth of the weekly quota consumed by the smaller ACP run. This report does not include per-request token counters from both runs, so the caching explanation is an interpretation supported by the architecture and observed quota behavior, not an isolated measurement.

## Ban reports by client type

This part of the research classifies Antigravity bans by what the affected user reported using **before** the ban. It is a community dataset, not an official Google disclosure. Three groups are distinguished:

- **Official only:** official Antigravity IDE, desktop app, web UI or CLI.
- **Officially permitted third-party:** unmodified `agy acp` through third-party frontends, `agy -p` headless scripts, the December 9 Ultra third-party pilot, or an official Gemini API key.
- **Unofficial third-party:** OAuth proxies/shims, OpenClaw/OpenCode OAuth integrations, account rotators, quota monitors and similar tools.

### Era-by-era forum split

An all-time crawl of the Google AI Developers Forum Antigravity category found 1,873 genuine ban/suspension threads out of 10,747 topics (17.4%). From a stratified random sample of 200 banned original posts (50 per era, full post bodies classified by pre-ban usage), the split across eras was:

| Period | Est. unique OPs | Official only (% of all) | Officially permitted (% of all) | Combined compliant (% of known) | Unofficial third-party (% of known) | Unspecified (% of all) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Jan-Oct 2026 | ~249 | 28.9% | 0.0% | 38.2% | 61.8% | 24.4% |
| Nov 2026 (16x surge) | ~694 | 22.4% | 6.1% | 35.9% | 64.1% | 20.4% |
| Dec 1-16, 2026 | ~517 | 16.3% | 10.2% | 44.8% | 55.2% | 40.8% |
| Dec 17-22, 2026 | ~169 | 30.0% | 8.0% | 52.8% | 47.2% | 28.0% |
| All-time total | ~1,630 | 22.3% | 6.7% | 40.4% | 59.6% | 28.3% |

The Dec 17-22 row is the source of the **52.8% vs 47.2%** figure. It was the first sampled period where combined official/compliant users were slightly over half of known-usage ban reports. Officially permitted third-party setups rose from 0% in Jan-Oct to 6.1% in November and 10.2% in Dec 1-16.

### All-time known-usage breakdown

Projecting the stratified sample onto all verified Antigravity forum victims (with 95% margin of error for all-ban shares):

| Category | % of all bans | % of known-usage bans | Est. unique ban OPs | Est. total unique users incl. megathreads |
| --- | ---: | ---: | ---: | ---: |
| Unofficial third-party | 42.8% (+/- 7.7%) | 59.6% | ~697 | ~974 |
| Official Google tools only | 22.3% (+/- 6.4%) | 31.1% | ~363 | ~508 |
| Officially permitted third-party | 6.7% (+/- 4.0%) | 9.3% | ~109 | ~152 |
| Combined compliant subtotal | 28.9% | 40.4% | ~472 | ~660 |
| Unspecified | 28.3% (+/- 6.9%) | - | ~461 | ~645 |
| Total verified Antigravity forum victims | 100% | 100% | ~1,630 | ~2,279 |

Across all-time data, unofficial third-party tools still account for about six in ten known-usage bans; official-only and officially permitted setups together account for about four in ten.

### Forum census and timeline

- Google AI Developers Forum Antigravity category: **1,873** genuine ban/suspension threads, **1,777** unique original posters, plus **649** net-new victims found by expanding 32 ban megathreads, for **2,426** verified unique banned users in that category. The crawl excludes quota lockouts, agent crashes, unsupported-location errors, validation errors and pure policy questions (sample audit precision 34/35).
- Across all official Google forums and trackers (including `support.google.com`, other forum categories, `discuss.google.dev`, and official Google GitHub trackers), the research estimates **~2,000+ ban threads** and **~2,550-2,650+ verified unique banned users** for Antigravity/`cloudcode-pa` as a conservative lower bound.
- **81.5%** of the Antigravity category's ban threads (1,526 of 1,873) were posted between Nov 1 and Dec 22, 2026. November had 774 threads and Dec 1-22 had 752.
- Title-level patterns across the 1,873 threads: 424 mention stuck or unanswered appeals, 357 mention paid Google AI Pro/Ultra plans, 214 claim false-positive/official-only use versus 117 naming a third-party tool, proxy, OAuth or ACP, 90 report an appeal-portal desync (portal says active while requests still return `403 TOS violation`), and 38 report a repeat or permanent ban.

### Cross-platform observations

- **FeedbackBench** (16-week X + Reddit dataset built Dec 21, 2026) ranked Antigravity last of six coding agents on account bans (score 0.384; **734 complaints vs 19 praises**). Antigravity users posted about bans 4.31x more often than users of other agents and accounted for 33% of all ban complaints across the tracked industry. Non-harness failure modes in its table (215 sudden unexplained suspensions + 64 multi-account/identity + 41 VPN/IP + 11 content-classifier = 331 user-weeks) exceeded third-party harness bans (211 user-weeks).
- An independent tracker cited on X on Dec 15, 2026 counted **2,112 public Antigravity lockout reports**, 1,663 of them since Nov 1.
- Reported official/compliant false-positive traps included day-1 or zero-usage bans, device/IP cascading bans after an account on the same machine was flagged, manual account switching or multi-PC/shared-host use, official prompt/tool-name false positives, read-only quota monitors hitting service endpoints, permitted `agy acp`/`agy -p`/Ultra-pilot users still receiving automated bans, and appeals taking 10-100+ days or failing to stop rebans.
- Across GitHub, Reddit and X, unofficial OAuth shims/proxies were repeatedly reported as banning accounts within minutes or on the first prompt. Maintainers of several unofficial integrations paused or removed Antigravity OAuth support or warned users to only use accounts they could afford to lose.

### Raw forum share vs per-account risk

The 52.8% recent forum share and the earlier era splits are **raw counts of public reports**, not measurements of per-account probability:

- The user bases are lopsided and their sizes are unknown. Official Antigravity has vastly more users than the remaining unofficial OAuth shims, so a larger raw count of official victims can coexist with a lower per-account probability. The reverse cannot be ruled out from counts alone either.
- Illustrative example from the research notes (not an estimate of real user counts): if 500,000 official users produce 51 bans (~0.01%) while 5,000 unofficial OAuth users produce 34 bans (~0.68%), official users are the majority of victims (51 > 34) while an individual unofficial user's odds would be roughly 68x higher. This is a hypothetical showing why raw counts cannot answer the per-account question; it is not evidence that those are the real rates.
- GitHub issue trackers report high hit rates for some unofficial OAuth users, including users reporting almost 100% of nearby accounts banned, 4 of 4 / 5 of 5 / 2 of 2 Pro accounts lost, and a single-account normal-usage test banned in 45 minutes (~50 requests) with zero preceding 429s. These are anecdotes, not a denominator-based rate.
- Self-reporting bias pushes in both directions: when appealing, users may omit unofficial tools or background quota checkers, leaving 28.3% of cases unspecified and sometimes misclassifying "official-only" usage.
- Risks are additive in principle: using Direct does not remove official false-positive risks (fraud checks, VPN drift, content classifiers, day-1 locks); the audit argues it adds OAuth-extraction and direct-endpoint exposure on top. The actual size of that added risk is not measured.

The research's honest conclusion is that Google's automated enforcement is hitting legitimate paying users in large numbers right now, and that public forum counts cannot establish whether following the ToS makes an individual account more or less likely to be banned. The data does not support a claim that ToS-compliant use is riskier per account than Direct, nor does it prove that Direct is safe. The compliance conclusion for Direct rests on the terms text and code path (see below), not on ban statistics. The dataset cannot establish causation, predict any individual outcome, or make any setup immune.

## Relevant Antigravity Terms (December 2026 summary)

This section summarizes the parts of the December 2026 Google Antigravity Additional Terms of Service that are directly relevant to ATool. It is an informational summary, not legal advice; consult the official terms for the exact wording.

- **Harness, OAuth and permitted integrations (Section 7):** The terms prohibit extracting Antigravity entitlements or credentials (such as OAuth tokens) for use outside the official Antigravity runtime, bypassing or modifying the harness, or repurposing the harness as a raw model proxy for an external agent loop or inference backend. They also prohibit pooling or reselling quota. Running the unmodified harness through supported interfaces is permitted, including third-party UIs over ACP, calling it as a tool or subagent from another harness, headless CLI use such as `agy -p`, and official extension mechanisms (custom agents, MCP servers, skills, rules, hooks, plugins). Direct mode's OAuth extraction and raw endpoint calls fall on the prohibited side; ACP is on the permitted side.
- **Interactions and deletion (Sections 3-4):** Google records user data, interaction data, related metadata and feedback while the Service is running, and may aggregate it across users. Users can request deletion by email or, for Remote Agents, from settings. Deletion requests do not undo any prior use.
- **Training, telemetry and third-party models (Section 6):** On personal accounts, Interactions may be used to improve Google and Alphabet products and may be reviewed by humans; users can opt out in settings. Gemini for business/Team plans do not use Interactions for training by default. With telemetry disabled, Google still processes data to provide the service, handle feedback and keep Antigravity secure, so telemetry-off is not zero data processing. Certain advanced third-party models (the terms cite Anthropic Fable 5/5.1 as examples) require telemetry to be enabled and carry a 30-day provider security retention period with no Zero Data Retention.
- **Other relevant clauses:** Users are responsible for their AI agents' actions and for supervising production use (Section 5). "AGY Skill" context files carry no warranty (Section 8). Third-party/open-source models bring their own terms (Section 9). Antigravity Marketplace usage is excluded from enterprise agreements (Section 10).

## Code forensics: how ATool compares

The research notes include a line-by-line audit of the repository's runtime code against community-reported ban mechanisms from November-December 2026 (GitHub issues, forum threads and cross-platform reports). The findings below are risk indicators from that audit, not proof that any single signal caused a ban. Line numbers refer to the audited revision and may move in later code.

### What ATool does better than noisy OAuth proxies

1. **Real current OAuth client ID and keychain session:** ATool reuses the existing `agy login` keychain credential (`gemini:antigravity-unified`) and the current Antigravity unified OAuth client ID (`app/src/agy-auth.ts`) instead of deprecated proxy client IDs or synthetic onboarding calls.
2. **Dynamic CLI version and build:** ATool runs the installed `agy --version` and scans the binary for the embedded `cl` build number (`app/src/agy-version.ts`), avoiding stale hardcoded version headers that were reported in older proxies.
3. **Single account, no retry storms:** ATool uses one signed-in account (no pooling or rotation) and stops cleanly on `401`/`403`/`429` without automatic retries (`app/provider/direct.ts`).
4. **On-demand token refresh:** tokens are refreshed only when a Direct request runs, after checking whether `agy` already refreshed the keychain entry; there is no background 24/7 OAuth refresh loop.
5. **High prefix-cache efficiency:** deterministic tool ordering and stable session affinity keep the prompt cache prefix reusable, which is consistent with the ~5x quota-efficiency difference measured in the field test above.

### Remaining detection vectors in Direct mode

| # | Signal | Where in ATool | Why it matters |
| --- | --- | --- | --- |
| 1 | Hardcoded User-Agent fragments `datacollection_opt_in=false; host_path=capture/1.0` on Direct and `fetchAvailableModels` requests | `app/src/agy-version.ts:54`, used by `app/provider/direct.ts` and `app/src/model-catalog-api.ts` | The audit states a real `agy` CLI does not send `host_path=capture/1.0`; this literal captured-traffic artifact can isolate ATool Direct users in backend logs. The hardcoded `datacollection_opt_in=false` also ignores the account's real telemetry setting (disabling telemetry is a legitimate Antigravity option, but it should not be baked into a spoofed header and some third-party models require telemetry enabled). |
| 2 | OpenCode's full `systemInstruction` (harness prompt, Code Mode catalog, `tools.opencode.session_move`, etc.) and OpenCode tool declarations (`read`, `edit`, `shell`, `execute`, `antigravity_delegate`) sent with `"userAgent": "antigravity", "requestType": "agent"` | `app/provider/direct.ts` request payload construction | Community reports cited in the audit say Google scans `systemInstruction` for third-party harness strings; even requests with `200 OK` and zero 429s were followed by delayed `403 TOS_VIOLATION` in one cited case. |
| 3 | Raw Node/Bun `fetch()` POSTs to `daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent` with minimal headers, no `loadCodeAssist` handshake, hardcoded project `aicode-consumers`, and a different TLS/HTTP stack than the compiled `agy` binary; `skip_thought_signature_validator` fallback when a signature is missing | `app/provider/direct.ts` (endpoint, project, transport, signature fallback) | The audit says second-stage/asynchronous detection can distinguish raw HTTP clients from the real `agy` binary even when prompt strings are clean. |
| 4 | Keychain OAuth extraction and direct token refresh outside the `agy` runtime | `app/src/agy-auth.ts` | This is the core Clause 6(a) issue for Direct mode; the audit notes token refresh against Google's OAuth endpoint with the embedded client credentials. |

Community reports cited in the audit include proxy retry storms, account pools banned in batches, a single-account "clean" test banned in about 45 minutes with no 429s, and delayed `403 TOS_VIOLATION` after passing 200-OK requests. Those reports are external evidence, not measured by ATool.

### Residual risks in ACP mode (out-of-the-box defaults)

The active ACP route (`app/src/bridge.ts` → `agy acp`) does not inject OpenCode's system prompt, keeps Antigravity's native tools, and is much cleaner than Direct. The audit still flagged four code-level add-ons that fire in ACP mode by default:

1. **Keychain OAuth metadata call even in ACP mode:** `app/src/bridge.ts:310` calls `loadAgentModelDetails()` → `fetchAgentModelDetails()` (`app/src/model-catalog-api.ts`) on startup, every 6 hours and on `/agy-reload`, POSTing to `v1internal:fetchAvailableModels` with the extracted keychain OAuth token and the `host_path=capture/1.0` User-Agent, even when `transport` is `acp`. It is bypassed only when `ANTIGRAVITY_DISABLE_MODEL_METADATA=1`.
2. **60-second idle quota polling:** Desktop `autoRefresh` defaults to `true` with `refreshIntervalSec: 60` (`app/gui/init.js`); the TUI sidebar runs a 1-second ticker that triggers cached `agy usage --json` refreshes every 60 seconds (`app/src/tui.tsx`, `app/src/usage.ts`). The audit notes that `agy usage --json` is a documented CLI command, but a round-the-clock 60-second idle cadence is an abnormal automated pattern.
3. **ACP process details and telemetry:** `--disable-telemetry` is not by itself a compliance violation. Disabling telemetry/data use is an available option in Antigravity settings, so honoring a privacy opt-out is legitimate. Two nuances remain: even with telemetry off Google still processes operational/security data, and some advanced third-party models require telemetry enabled, so force-disabling it unconditionally may conflict with those models or the account's real setting. Separately, `app/src/acp.ts` reports `clientInfo` as `opencode-antigravity-local` version `0.1.0`, and catalog discovery/reload spawns an extra `agy acp` + `newSession` subprocess (operational overhead/identification).
4. **Legacy provider path:** older `file://.../provider.mjs` configurations use `app/provider/provider.ts`, which injects OpenCode's full system prompt via `_meta.antigravity.systemPrompt.append`; current installs use the `aisdk:antigravity-local` bridge path, which does not. The installer migrates legacy entries.

Purely local subsystems (`antigravity-sessions.ts`, `session-sync.ts`) open Antigravity SQLite stores read-only and make no Google network calls. Delegation via `agy --print` is permitted by the terms for single human-triggered subagent calls, though the research notes rapid parallel/chained headless runs carry elevated automated-flag risk.

### Qualitative risk ranking from the audit

This table is the audit's qualitative assessment of exposed signals, not a measured per-account ban probability. There are no reliable exposure denominators for official or unofficial user populations, so the actual probability of a ban for any row cannot be calculated from public reports.

| Setup | Qualitative audit assessment | Compliance (Dec 2026 Section 6) | Why |
| --- | --- | --- | --- |
| Official Antigravity clients only (single account, stable IP, no quota monitors) | Fewest added technical signals (baseline false positives remain) | Compliant | Official binary, TLS stack, prompt, tools; no keychain token extraction or idle polling. Not zero risk because of official false positives. |
| Official Gemini API key (AI Studio / Vertex AI / included Cloud credits) | Fewest added signals for using Gemini inside OpenCode | Compliant | Separate official API path; avoids the `cloudcode-pa` consumer Antigravity ban system. |
| ATool ACP mode, hardened (`transport: acp`, `ANTIGRAVITY_DISABLE_MODEL_METADATA=1`, Desktop auto-refresh off, TUI sidebar off) | Low-moderate added signals | Compliant under Section 6 | Unmodified `agy acp`; only occasional ACP/headless false positives reported. |
| ATool ACP mode, out of the box | Moderate added signals | ACP route is permitted; metadata OAuth call and idle polling add exposure | Default metadata enrichment and 60-second polling still run. |
| ATool Direct mode | Highest added signals in the audit | Not ToS-compliant under Section 6(a)/(b) | Adds keychain OAuth extraction, direct `v1internal` calls, OpenCode system prompt/tools, and captured User-Agent fragments on top of official false-positive risks. |

### Suggested hardening options from the audit

These are recommendations from the research notes, not changes applied by this documentation update:

1. Default the installer to `acp` instead of `direct`, keeping Direct behind an explicit opt-in warning.
2. Skip `loadAgentModelDetails()` when transport is `acp`, so ACP mode never reads the OS keychain or calls `v1internal:fetchAvailableModels`.
3. Stop 24/7 idle quota polling; refresh `agy usage --json` only after a turn finishes or on explicit user action.
4. Keep telemetry opt-out available as a legitimate privacy choice (for example, default to telemetry off for users who want it), but make it respect the user's real Antigravity setting and model requirements instead of forcing `--disable-telemetry` unconditionally. Remove the `host_path=capture/1.0` User-Agent fragment, noting that cleaning the User-Agent does not make Direct ToS-compliant or undetectable.
5. For a ToS-safe Direct-style OpenCode loop with prefix caching, use OpenCode's official Gemini API key provider (AI Studio or Vertex AI) instead of Antigravity OAuth.

## Practical implications

- Long research and tool-heavy sessions can complete substantially more work before hitting the 5-hour or weekly quota windows in Direct mode: the Direct run used 15% of the 5-hour quota and 3% of the weekly quota, versus 73% and ~19% for ACP on the smaller task.
- The same efficiency applies to large codebases and large sessions, and to using ATool to inspect or extend ATool's own codebase.
- The author reports deeper results on the larger Direct run. Any link to higher coding precision is a practical expectation from running longer and deeper within the same quota, not a controlled coding benchmark in this report.
- The quota advantage of Direct mode does not change the risk and compliance conclusions above: ACP remains the supported route, and official Gemini API access is the option that avoids the Antigravity OAuth ban surface altogether.

## Limitations

- One quota run per transport; there were no repeated trials.
- The two runs used different task scopes (the Direct workload was roughly 15x larger), so wall time and quota use are not a like-for-like benchmark of identical prompts.
- Prompts, tools, task scope and quota state were not systematically varied.
- Ban-report data is self-reported community data, not an official Google disclosure. Different subset definitions produced different recent shares (for example, 52.8% in the Dec 17-22 stratified sample versus ~60%-65% for "recent/known-usage" in a smaller 199-user dataset); all figures should be treated as estimates.
- There are no reliable user-count denominators for official vs unofficial populations and no controlled study of enforcement outcomes, so per-account ban probability and the practical effect of following or violating the ToS cannot be measured from these reports. The compliance assessment rests on the terms text and code audit, not on ban data.
- The code audit identifies risk indicators from the audited revision and community reports; it does not prove which signal, if any, triggers enforcement for a given account.
- This report is informational, not legal advice; consult the current official Antigravity terms for your account and plan.
