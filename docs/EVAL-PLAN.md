# Evaluation plan

The repository can check its own structure: the ledger regenerates byte for byte,
the graph rebuilds from it, every bridge is unit-tested and the offline chain
proves byte equality. None of that says whether the map is *useful* for a task.
This plan defines how we would measure that, and records the small smoke that was
actually run.

Numbers live in [eval/smoke-report.md](eval/smoke-report.md), which is generated
from the task list. This document defines the method and does not repeat them.

## Task taxonomy

Composition work is usually graded on four task shapes, the four-level framing
used by CompToolBench-style benchmarks. Each level stresses a different part of
the graph:

| level | shape | what it stresses | example from this ledger |
|---|---|---|---|
| single-step | one tool answers the request | capability coverage and a usable input schema | "read one local file" |
| sequential | A's output feeds B | edge tier, tag/scope match, required fields | `web_search` → `web_fetch` |
| parallel | two independent producers feed one consumer | whether a task-level value can be assembled, and that the graph is pairwise only | "grep hits plus a directory listing into one file" |
| graph | a path of 3–4 hops, possibly through a destructive or irreversible target | search, gates, and whether intermediate hops survive `--allow-incomplete` | `glob` → `terminal_open` → `terminal_read` |

Levels are declared in `docs/eval/tasks.json`; a task states its start and end
capability, an expected reachability class (`expect.mode`), and nothing else.
Candidate selection is deliberately human here, so the smoke measures the graph,
not the keyword matcher. The run compares `expect.mode` with the computed class
and reports every mismatch, so a graph change cannot quietly re-score a task.

## Metrics

### 1. Path reachability

Two numbers, because the gates are part of the answer, and both are reported per
task shape:

- **safe mode**: `cap.mjs chain` finds a route with no waiver — exact or semantic
  edges only, every hop's required fields filled or defaulted, no destructive or
  irreversible target.
- **any waiver**: a route exists once `--loose`, `--allow-incomplete` and
  `--allow-destructive` are allowed.

Single-step tasks are counted separately and never enter the multi-hop rates: they
are reachable by definition and have no hop to fill, so mixing them into the same
denominator moves a percentage without saying anything about composition. This is
why the report shows single-step reachability on its own line, multi-hop
reachability in safe and waived form, and correctness over multi-hop tasks only.

A single-step task counts as reachable when the capability exists with an input
schema. Reporting only the safe number hides capability the graph has; reporting
only the waiver number hides that the graph is not yet trustworthy, so both are
published side by side.

### 2. Path correctness

A human reads each reachable route and answers one question: *walking these hops
in this order, does the target field actually receive the value the goal needs?*
Verdicts are `correct`, `wrong`, `unclear`, recorded with a one-sentence reason in
`tasks.json`.

The reviewer must be able to name the producer field and the consumer field for
every hop. "The names look alike" is not a reason: `grep.matches[].path` →
`write.file_path` is `wrong`, because the first is a path to a matched file and the
second is the file to write.

For a task with no path, the reviewer records `unreachable-agreed` or
`unreachable-wrong`, so "the graph said no" is judged too.

**Protocol rule:** a verdict is never edited to move a number. If a route is
arguable, it is `unclear`, and it stays `unclear` until someone re-runs the task
after a graph change.

### 3. Required-field completion

Per hop, the target's `required` array is split into:

- **filled** — the edge provides the field,
- **defaulted** — the schema declares `default`, `const`, or a single-value `enum`,
- **missing** — none of the above, or the target has no input schema at all
  (reported as `unknown`, never silently counted as complete).

The metric is complete hops ÷ all hops on the routes that were found. It measures
whether a route is *executable*, separately from whether it is *right*: a route can
be correct but incomplete (G1 needs a user constant) or complete but wrong.

## Running it

```
node tools/eval-smoke.mjs            # rewrite docs/eval/smoke-report.md
node tools/eval-smoke.mjs --check    # fail when the report is stale
node tools/eval-smoke.mjs --json     # machine-readable records
```

The smoke uses the same `lib/graph.mjs` search as `tools/cap.mjs chain`, so
"reachable" means one thing across the CLI, the evaluation and the tests. Adding a
task means appending to `tasks.json`, reviewing the route, and re-running.

## What this smoke is not

- **The task list is small and authored against this ledger.** It is a smoke test,
  not a benchmark result, and no conclusion about DSH capability composition should
  be drawn from it. Its size and the last numbers are in
  [eval/smoke-report.md](eval/smoke-report.md), which is generated from the task
  list; every task carries an `expect.mode` that the run checks.
- **Nothing is executed.** A route can be correct on paper and fail when walked;
  bridges are offline functions that no task here runs.
- **Parallelism is approximated.** The graph is pairwise, so a task that needs two
  values merged into one call is judged by its slowest edge, not modelled.
- **One reviewer, interested in the result.** No inter-rater agreement.
- **Depth is capped at 4 hops** because that is what the search does.

## What a real evaluation would add

1. An external task set written without looking at this ledger, so task selection
   is not circular.
2. Execution-based correctness: walk the route with fixtures and assert the target
   call's arguments, not just the edge labels.
3. Two reviewers, with disagreements reported.
4. A paired baseline: the same tasks answered by keyword search over tool
   descriptions, so the graph's contribution is measurable rather than assumed.
5. Parallel cells as first-class nodes, since a single pairwise graph cannot
   represent "both of these feed one call".
