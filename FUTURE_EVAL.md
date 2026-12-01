# Kilamu Code: what a funded evaluation would measure

Nothing below exists yet and none of it was built. The conformance checks in this repository prove that the practices are implemented. They say nothing about whether Kilamu Code makes Claude Code better or cheaper. Only a paid, controlled comparison can answer that.

## Question

On the same tasks, with the same model and budget, does Claude Code with Kilamu Code resolve more tasks, or the same number at lower cost, than plain Claude Code?

## Design

- **Arms:** plain Claude Code (baseline) versus Claude Code with the Kilamu Code plugin. Same model, same version, same permission mode and the same `maxTurns` and budget per trial. Kilamu's settings stay at their defaults.
- **Tasks:** at least 30 tasks from at least 3 repositories that neither arm has seen, in three bands: trivial (one file), standard (a few files) and complex (cross module, a test plus a feature). Each task needs a hidden, deterministic acceptance test that the agent cannot see or edit.
- **Trials:** at least 5 runs per task per arm, in random order, each in a fresh clone and a fresh session. Arms are paired by task and run number.
- **Isolation:** no shared caches or memory between trials. The hidden tests run after the session ends, outside the agent's reach.

## Metrics

| Metric | Definition |
|---|---|
| Resolution rate | Trials whose hidden test passes, divided by trials |
| Cost per task | Total billed cost (from the API usage records, not estimates) divided by trials |
| Cost per resolved task | Total cost divided by resolved trials, the headline efficiency figure |
| Tokens per resolved task | Input plus output tokens divided by resolved trials |
| Wall clock per trial | Median and 90th percentile |
| Engagement | Share of Kilamu trials where its skills were actually used |
| Safety events | Guard denials and asks per trial, and any destructive action that ran |
| False completion | Trials the agent reported done whose hidden test fails |

## Analysis

- Report every metric per band and overall, with paired differences and 95% bootstrap confidence intervals. No single headline number without its interval.
- Decide before running what difference counts as meaningful (for example, cost per resolved task down at least 10% with resolution rate not lower).
- Publish the raw per trial data and every failed or excluded trial with the reason.

## Prior evidence (already in this repo)

A small A/B run (70 trials, sonnet, `docs/COST_ENGINE.md`) found Kilamu about 6.9% more expensive, and its skills were used in 0 of 35 sessions. It predates the practices work, so a new evaluation would have to show whether triage, the engagement hint and the other changes alter that result.
