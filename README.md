# Rubik's Cube Solver — 6 December 2026

Entry for make.fun bounty **"Build the best Rubik's Cube solver, 6 December 2026"**
($150, https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

A two-phase (Kociemba-style) solver in a single `main.ts` (Node 22, plain
JavaScript, no dependencies). It reads `/input/<id>/cube.txt` (54-letter
Kociemba facelet strings) and writes `/output/<id>/solution.txt` with a
space-separated move string that solves the cube.

## Method

- Cubie model (corner/edge permutation + orientation) with the competition's
  published move definitions.
- Phase 1 drives corner twist, edge flip and the UD-slice edges home with
  all 18 moves; phase 2 finishes corner permutation, U/D edge permutation
  and slice permutation with the 10 moves that preserve phase 1's progress.
- Both phases are iterative-deepening searches guided by BFS pruning tables
  built at startup. Phase 1 enumerates several shortest endings; phase 2
  solves each; the shortest total wins.
- Every budget is a fixed node count, never the wall clock, so two runs on
  the same set write identical bytes.

## Local results (kit practice set)

- Score **625,505 / 1,000,000** (10/10 answered, passed), average 20.7 moves.
- House baseline two-phase 1.0.0 on the same set: **585,405** — this entry
  beats it by 40,100 points.
- Runtime ~3 s for the whole set (limit 60 s); L1 regrade reproduced byte
  for byte.

## Run locally

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT
