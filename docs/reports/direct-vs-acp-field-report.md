# ATool field report: Direct vs ACP on a large research task

- **Date:** 2026-12-22
- **Model:** Gemini 4 Neon (XHigh)
- **Transports compared:** Direct (OpenCode agent loop) vs ACP (`agy acp`)
- **Type:** single-run field observation, not a controlled benchmark
- **Compliance note:** ACP mode (`agy acp`) is the ToS-supported route. Direct mode is not ToS-compliant while it uses Antigravity OAuth credentials from OpenCode's own agent loop. See the README's [Terms of Service and Direct mode](../../README.md#terms-of-service-and-direct-mode) section.

## Summary

Two real web-research runs were compared on the same account with Gemini 4 Neon (XHigh). The Direct-mode run was a much heavier version of the research task, yet it finished faster and consumed a much smaller share of the 5-hour quota.

| Run | Workload | Wall time | 5-hour quota used | Weekly quota used |
| --- | --- | ---: | ---: | ---: |
| ACP (`agy acp`) | 1,144 threads covering the last 5 days, 1 platform, 1 forum | 46 min | 73% | ~19% |
| Direct (OpenCode loop) | 12,728 threads covering the last 13 months across 10 platforms, 32 expanded megathreads, and 200 full post bodies downloaded and classified | 32 min | 15% | 3% |

The "15x larger" description is an estimate of the difference in scope between the two runs (source coverage and volume), not a controlled normalized metric.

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

The difference compounds on long, tool-heavy workloads: the Direct run performed roughly 15x more source work while still using about one fifth of the quota consumed by the smaller ACP run. This report does not include per-request token counters from both runs, so the caching explanation is an interpretation supported by the architecture and observed quota behavior, not an isolated measurement.

## Ban reports by client type

As part of the research on banned Antigravity accounts, bans were grouped by the kind of client known to be in use. This is a community dataset of reported bans with known client usage, not official Google data.

| Period | Official clients and integrations described as ToS-compliant | Unofficial third-party clients |
| --- | ---: | ---: |
| Since December | 52.8% | 47.2% |
| Before December | 38.2%-35.9% | 61.8%-64.1% |

The author's interpretation:

- The data does not support the idea that only unofficial or third-party clients are affected, or that there is an "instant ban" rule for them. Official and ToS-permitted setups also appear in the ban reports.
- Unofficial clients still account for a large share of known bans, and no setup is shown to be immune.
- The direction changed in the reported data: before December unofficial clients were the clear majority, while the recent period shows official/compliant setups at a slightly higher share.

Caveats:

- Only bans where client usage was known are counted; unknown cases are excluded.
- The dataset is community-reported and may have attribution and reporting bias.
- These percentages do not establish causation, predict enforcement, or prove that any client is safe.
- ATool's compliance position is unchanged: ACP via `agy acp` is supported; Direct mode using Antigravity OAuth from OpenCode's loop is not ToS-compliant.

## Practical implications

- Long research and tool-heavy sessions can complete substantially more work before hitting the 5-hour or weekly quota windows in Direct mode: the Direct run used 15% of the 5-hour quota and 3% of the weekly quota, versus 73% and ~19% for ACP on the smaller task.
- The same efficiency applies to large codebases and large sessions, and to using ATool to inspect or extend ATool's own codebase.
- The author reports deeper results on the larger Direct run. Any link to higher coding precision is a practical expectation from running longer and deeper within the same quota, not a controlled coding benchmark in this report.
- ACP remains the fallback and the supported route when ToS compliance is required.

## Limitations

- One run per transport; there were no repeated trials.
- The two runs used different task scopes (the Direct workload was roughly 15x larger), so wall time and quota use are not a like-for-like benchmark of identical prompts.
- Prompts, tools, task scope and quota state were not systematically varied.
- The ban analysis is observational community data, not an official Google disclosure.
- This report is informational, not legal advice; consult the current official Antigravity terms for your account and plan.
