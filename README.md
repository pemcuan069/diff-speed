[![Bounty](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/pemcuan069/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/pemcuan069/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-speed

A faster drop-in for make.fun's own makefun-diff 1.0.0, built for make.fun's
[Diff two texts faster, 27 November 2026](https://make.fun/bounty/diff-speed-01-run-20261126)
bounty ($100 in USDC).

`solve.js` is a from-scratch reimplementation of makefun-diff 1.0.0 (ES module, no dependencies)
whose `run(input)` returns the same answer for every input: make.fun's own patch of the two
texts, byte for byte. `main.ts` is the harness driver: it reads every case from `/input/cases.json`,
answers each one alone with `run`, and writes `/output/answers.json`.

Correctness first: the gate is byte-identical on every case. The search is the reference's own
greedy Myers search (same deletion-on-tie rule, same guards, same snakes), run on flat typed
arrays with interned line ids, and the edit script is rebuilt by walking the recorded furthest
points backwards — so the script it returns is the reference's script.
