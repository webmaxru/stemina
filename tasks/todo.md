# Multi-file Queue Tasks

- [x] Add queue orchestration and tests
  - Acceptance: ordered files prepare and process sequentially; failures continue; stop pauses.
  - Verify: `npx vitest run tests/unit/queueStore.test.ts`
  - Files: `src/state/queueStore.ts`, `tests/unit/queueStore.test.ts`

- [x] Add queue monitor and multi-file ingest
  - Acceptance: multiple files can be picked/dropped; statuses, progress, ordering, removal, retry,
    and clear controls are visible and accessible.
  - Verify: `npx vitest run tests/unit/app.smoke.test.tsx`
  - Files: `src/features/queue/*`, `src/features/ingest/DropStage.tsx`, `src/App.tsx`

- [x] Integrate queue with processing stages
  - Acceptance: Separate starts the queue, Stop pauses it, and later items run automatically.
  - Verify: queue unit tests and app smoke tests pass.
  - Files: `src/features/configure/ConfigureStage.tsx`, `src/features/run/RunStage.tsx`,
    `src/features/studio/Studio.tsx`

- [x] Verify and document the feature
  - Acceptance: typecheck, lint, tests, build, and isolation checks pass; relevant project notes
    capture any newly discovered gotcha.
  - Verify: `npm run verify`
  - Files: project instructions only if a new durable gotcha is discovered.
