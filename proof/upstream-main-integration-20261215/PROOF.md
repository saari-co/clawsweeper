# Upstream integration — 2026-12-15

`saari-co/clawsweeper` · `sync/upstream-openclaw-20261215` → `saari-integration`

The merge preserves `13f9291bebffa3d05b8160b2fc9f93903568f869` as first parent and `openclaw/clawsweeper` main `743f596dafcffdc574ce4b756a1f12739425d669` as second parent. The latter adds 236 commits since `b5cb826882d5093d711ad52428aff7828dcdacb8`. The previous 66 fork-only commits stay reachable. Count from the actual landed commit before pinning; a GitHub merge commit adds another commit.

## What changed

- Keep the Saari review procedure, process-only gates, exact-tuple identity, report/body binding and media controls alongside upstream's separate issue/PR policy hashes, structured prompt metadata, usage ledger, asynchronous cache revalidation and target-aware reporting.
- Upstream now admits unverified source findings and masks and rescans prompt values. Native repository overlays and the exact-tuple producer keep the stricter reviewed-fixture classifier, Git metadata replay, refusal inventory and literal witnesses. The historical Ship event proof remains in its original directory; it is not evidence about the unrelated upstream push-relay fixture.
- Reviewed the queue, re-review source drift, publication freshness, check readiness and stale-PR policy changes as imported upstream behavior, not authorization to run apply or alter a live queue.

## Controlled verification

macOS, Node 24.22.1, pnpm 12.15.0, Homebrew Bash first on PATH, `TMPDIR=/private/tmp`. Run from the integration worktree after `pnpm install --frozen-lockfile`.

- `pnpm run check:fast` passed static checks, typechecking builds and lint. Both `dist/clawsweeper.js` and `dist/repair/publish-main.js` exist.
- `node scripts/proof-scan-witness-reasons.mjs .artifacts/sync/witness-final.json` exercised the built engine and version-checked scanner on two local committed ranges. Both unknown synthetic fixtures refused with exit 79. The unique literal and repeated literal produced distinct source-witness reasons; no provider ran.
- `node scripts/prove-saari-exact-tuple-consumer.mjs --consumer-checkout <fixture>` exercised the built bundle writer and the independently hash-checked parser from the four files in `config/saari-exact-tuple-consumer-pin.json`, exported at `f42875beeeab4cc1e82b701a692ff38ec8ac4a64`. One comprehensive bundle accepted; eight mismatched or incomplete bundles rejected.
- `CLAWSWEEPER_CANONICAL_TEST_ENGINE=$PWD node --test ~/Developer/repos/saari-co/spark-dgx/lanes/clawsweeper-review/tests/{test_canonical_state,test_saari_canonical_state}.mjs` passed 19/19, zero skipped, against `spark-dgx` at `8988fa7f76405f47493afc9fe0b0b117fe315567`. Includes isolated private tuple publication through the built repair publisher without Git fallback.

Full-suite, CI, review and exact candidate identities belong in the PR body. These local checks do not establish live provider, queue or deployment health. No Spark engine cache staging, pin promotion, deployment or live apply is part of this integration.
