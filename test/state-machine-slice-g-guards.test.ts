import assert from "node:assert/strict";
import test from "node:test";

import { resolveChangelogConflictText } from "../dist/repair/mechanical-rebase-conflicts.js";
import {
  resolveDailyReportPointer,
  runMaintainerReportNotifier,
} from "../dist/repair/notify-maintainer-report.js";

test("a missing maintainer report date does not publish a different day", async () => {
  const index = {
    latest: {
      day: {
        period: "day",
        key: "2026-05-22",
        href: "day/2026-05-22/",
        data: "day/2026-05-22/data.json",
      },
    },
    entries: [
      {
        period: "day",
        key: "2026-05-21",
        href: "day/2026-05-21/",
        data: "day/2026-05-21/data.json",
      },
      {
        period: "day",
        key: "2026-05-22",
        href: "day/2026-05-22/",
        data: "day/2026-05-22/data.json",
      },
    ],
  };
  assert.equal(
    resolveDailyReportPointer({
      baseUrl: "https://reports.openclaw.ai/",
      date: "2026-05-99",
      index,
    }),
    null,
  );

  const fetched: string[] = [];
  const summary = await runMaintainerReportNotifier(["--date", "2026-05-99", "--strict"], {
    fetch: async (input) => {
      const url = String(input);
      fetched.push(url);
      if (url.endsWith("/index.json")) return Response.json(index);
      return Response.json({ period: { key: "wrong-day" } });
    },
    log: () => undefined,
    env: {
      CLAWSWEEPER_OPENCLAW_HOOK_URL: "https://claw.example/hooks",
      CLAWSWEEPER_OPENCLAW_HOOK_TOKEN: "secret",
      CLAWSWEEPER_DISCORD_TARGET: "channel:123",
    },
  });

  assert.equal(summary.status, "skipped");
  assert.equal(summary.reason, "daily report not found");
  assert.equal(summary.sent, 0);
  assert.equal(summary.exitCode, 1);
  assert.equal(
    fetched.some((url) => url.includes("2026-05-21") || url.includes("2026-05-22")),
    false,
  );
  assert.equal(
    fetched.some((url) => url.includes("claw.example")),
    false,
  );
});

test("diff3 changelog conflicts keep entries that both sides still share with the ancestor", () => {
  const resolved = resolveChangelogConflictText(`# Changelog

## Unreleased

### Fixes

<<<<<<< HEAD
- Runtime: keep the existing unreleased fix.
- Gateway: add the repair-side fix.
||||||| parent
- Runtime: keep the existing unreleased fix.
=======
- Runtime: keep the existing unreleased fix.
- Gateway: add the main-side fix.
>>>>>>> main
`);

  assert.equal(
    resolved,
    `# Changelog

## Unreleased

### Fixes

- Runtime: keep the existing unreleased fix.
- Gateway: add the repair-side fix.
- Gateway: add the main-side fix.
`,
  );
});
