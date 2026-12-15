# Frozen official UI sources

This directory is the provenance record for the official shadcn/ui and
assistant-ui sources vendored under `src/components/ui/`,
`src/components/assistant-ui/`, the two assistant-ui hooks and the generated
`src/hooks/use-mobile.ts` / `src/lib/utils.ts`.

| File | Contents |
| --- | --- |
| `shadcn-base-nova.generated.json` | The frozen output of `shadcn@4.24.1` (`style: base-nova`, neutral base colour, lucide, CSS variables) for the 34 shadcn/ui components plus its generated hook and utility (36 entries, 56 vendored files in total). `drawer.tsx` is the pinned Base UI Drawer re-adopted by issue #504. |
| `assistant-ui-thread-registry.json` | The frozen `@assistant-ui/react@0.15.40` `base-nova` `thread` registry closure: 18 registry items, 21 declared file entries, 20 unique files (18 under `src/components/assistant-ui/` and 2 under `src/hooks/`). `elements/approval-card` and its dependency are excluded. The registry files are byte-identical to the pinned source commit `49576871e4c83e55296ea9513da8532d8b50f76b`. |
| `official-ui-manifest.json` | Every vendored path, its source path (or registry URL), and its SHA-256; plus the generator/assistant-ui pins and the hashes of the two snapshots. |

## Commands

```bash
# Verify byte identity and the complete official-file inventory (CI gate).
pnpm vendor:ui:check

# Materialize every declared file from the frozen snapshots, verbatim.
pnpm vendor:ui

# The same check including tamper/unexpected-file/missing-file proofs.
node --test scripts/official-ui-sources.node-test.mjs
```

`scripts/vendor-official-ui.mjs` is the only materializer. It never transforms
content: shadcn registry paths keep their declared `src/components/ui/…` /
`src/hooks/…` / `src/lib/…` location, and assistant-ui registry paths keep
their declared `components/assistant-ui/…` / `hooks/…` location under `src/`.
Editing a vendored file by hand breaks `verifyOfficialUi()`; edit neither the
manifest nor the snapshot to hide such a change. Application code composes
these files through their public props only (see `DESIGN.md`).
