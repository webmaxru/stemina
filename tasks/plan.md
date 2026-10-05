# Spec and Plan: Multi-file Processing Queue

## Objective

Let people add several audio files at once and process them sequentially in one browser tab. The
active track continues to use the existing decode, configure, separation, studio, and OPFS flows.
The queue makes ordering, status, failures, and aggregate progress visible without uploading audio
or running concurrent GPU jobs.

## Tech Stack and Commands

- React 19, TypeScript strict, Zustand, CSS modules
- Test: `npx vitest run`
- Typecheck: `npm run typecheck`
- Lint: `npx eslint .`
- Build: `npm run build`
- Full verification: `npm run verify`

## Project Structure

- `src/state/queueStore.ts`: queue state and sequential orchestration
- `src/features/queue/`: queue monitor and controls
- `src/features/ingest/DropStage.tsx`: multi-file selection and drag/drop entry
- `src/features/configure/ConfigureStage.tsx`: starts the prepared queue
- `src/features/run/RunStage.tsx`: queue-aware stop behavior
- `src/App.tsx`: persistent queue monitor
- `tests/unit/queueStore.test.ts`: orchestration and editing behavior
- `tests/unit/app.smoke.test.tsx`: rendered queue UX and accessibility

## Code Style

Use focused Zustand actions and semantic HTML. Queue status is explicit rather than inferred:

```ts
interface QueueItem {
  readonly id: string;
  readonly file: File;
  readonly status: 'queued' | 'decoding' | 'ready' | 'processing' | 'complete' | 'failed';
  readonly error: FailureInfo | null;
}
```

## Testing Strategy

- Unit-test queue ordering, sequential execution, continuation after failures, retry, and removal.
- Smoke-test multi-select, queue status copy, controls, progress semantics, and accessible labels.
- Run the repository's complete verification command after implementation.

## Boundaries

- Always: process one file at a time; preserve the current separator pipeline; retain completed
  OPFS sessions; surface per-item errors; keep queue controls keyboard accessible.
- Ask first: new dependencies, concurrent model runs, persistence of raw queued `File` objects
  across reloads.
- Never: upload audio, run multiple GPU separations concurrently, silently discard a failed item,
  or reorder the engine's stem results.

## Success Criteria

1. File picker and drag/drop accept multiple audio files and preserve their order.
2. The first file is decoded for configuration; starting it processes every queued file
   sequentially with the selected settings.
3. Queue monitor shows per-file state, active progress, counts, and aggregate progress.
4. Queued items can be reordered or removed; failures can be retried; completed items can be
   reopened; completed/failed items can be cleared.
5. A failed file does not block later files.
6. Stopping pauses the queue without losing queued work.
7. Existing single-file behavior, exports, restored sessions, and tests continue to work.

## Risks and Mitigations

- **Large files in memory:** only the active decoded track is held; queued entries retain browser
  `File` handles, and completed audio remains in OPFS.
- **Stale async work:** queue runs use a generation token; stop/edit operations invalidate the
  current loop before it can advance.
- **Pipeline reuse:** orchestration calls the existing session actions, preserving model reuse and
  backend fallback behavior.

## Implementation Order

1. Add queue state, editing actions, and sequential orchestration with focused tests.
2. Add the persistent queue monitor and multi-file ingest controls.
3. Wire configure/run/studio actions into queue semantics.
4. Add rendered UX tests, responsive styling, documentation notes, and full verification.
