# Dev-window result

Graded with the kit's own tooling:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

- **Net PnL: +0.093223670 SOL** (93,223,670 lamports), return +0.93%
- Fills: 48 · round trips: 24 · distinct mints: 24 · win rate: 25%
- Max drawdown: 0.0018 (0.18%) — guardrail is 50%
- Rejected orders: 0 · failed txs: 1
- Determinism: the grader executes the bot twice; the two action logs matched
  (`action_log_sha256 44e8ddaaa665e958ea74822562a680776adff72725cf5d89e4bcc6c542f94a34`)
- `result_sha256 ea3238a84c4b33b2776aecbda69332bce48ce751b05cc670aa97b0b65d72ab59`
- Concentration: top 3 coins made 85.8% of the gains; net without them −0.0062 SOL.
  At 2x fees the local sim still scores +0.0139 SOL.
- Guardrails: 24 distinct mints with ≥ 0.01 SOL round trips (min 20) — met.

Local multi-window checks (`tools/quarters.ts`, same strategy):

| window | net PnL (SOL) |
|---|---|
| full 24 h dev | +0.0933 |
| half 1 | −0.0062 |
| half 2 | +0.0912 |
| q1 / q2 / q3 / q4 | −0.0062 / −0.0156 / +0.0537 / −0.0123 (baseSol 0.05 run) |

The edge is concentrated in a few coins per window — expected for this format, and
why the bot trades selectively (buy share ≥ 85%, breakout ≥ 25% over 40 trades)
instead of chasing every spike. The pilot momentum baseline scores −9.39 SOL on
the same dev window; the best submitted dev score at build time was +0.011 SOL.

Stress test (`grade-local --stress 10`, process driver): 10 rebuilt block-surrogate
copies of the dev window — median −0.02 SOL, p10 −0.07, p90 +0.02; 7 of 10 lost
money; dev score above 10 of 10 copies (warnings: dev score above 90% of copies,
half or more copies lost money). The copies are a spread, not a forecast: the
dev score leans on 3 coins, so the final 6 h window is high-variance — expected
roughly breakeven with a positive upside tail. (The first stress attempt with 20
copies failed on `ENOSPC` because the default TMPDIR is a 512 MB tmpfs; rerun
with TMPDIR under the home directory succeeded.)
