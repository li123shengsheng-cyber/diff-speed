# Fast makefun-diff

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/li123shengsheng-cyber/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/li123shengsheng-cyber/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff), written
for the [make.fun bounty **diff-speed-01-run-20261126**](https://make.fun/bounty/diff-speed-01-run-20261126) ("Diff two texts
faster").

`run({ old, new })` in `solve.js` returns make.fun's patch of the two texts
— the `makefun-diff/1` patch format — byte for byte what makefun-diff 1.0.0
returns, on every input. `main.ts` is the program the harness runs: it reads
every case from `/input/cases.json`, answers each one alone with `run`, and
writes `/output/answers.json`.

## How it works

Same rule as the reference: lines are cut after every `\n`; the edit script
keeps the common prefix, then the common suffix, and between them runs
Myers's greedy search with the deletion winning ties, no edge diagonal
pruned, and every run of equal lines followed to its end; the patch lists
hunks with 3 lines of context and merges change runs at most 6 kept lines
apart.

Same rule, faster execution:

- Every distinct line is interned once to a small integer id, so the search's
  hot loop compares integers instead of strings.
- The search keeps one `Int32Array` row per edit distance — the furthest old
  position reached on each diagonal — with no per-step allocation. The script
  is rebuilt by walking those rows back from the diagonal that reached both
  ends.
- The patch is assembled with a single array join.

Node 22, standard library only, nothing installed. Deterministic: no clock,
no randomness, no environment reads, so two runs write byte-identical
output.

## Verify locally

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

and compare `/tmp/out/answers.json` with the kit's
`practice/reference/expected.json` (or run the kit's `grade-local`).

## License

MIT — see `LICENSE`.
