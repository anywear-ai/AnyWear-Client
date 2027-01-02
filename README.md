# AnyWear Client

Welcome to the **AnyWear Client** repository. This is the frontend application for the AnyWear ecosystem, targeting both Desktop and Mobile platforms using a single codebase.

See [DESIGN.md](DESIGN.md) for the UI standard: the vendored shadcn/ui and assistant-ui sources, their pinned provenance, and the composition rules. The UI builds on those official components and the pinned default theme, customized through app-owned composition, documented component props and call-site classes.

## 🚀 Tech Stack

- **Framework**: [Tauri v2](https://v2.tauri.app/)
- **UI Library**: [React 19](https://react.dev/)
- **Language**: [TypeScript 5](https://www.typescriptlang.org/)
- **Build Tool**: [Vite](https://vitejs.dev/)
- **Styling**: [Tailwind CSS v4](https://tailwindcss.com/)
- **State Management**: [Zustand](https://zustand-demo.pmnd.rs/) (Global) & [TanStack Query v5](https://tanstack.com/query/latest) (Server State)
- **API Client**: [Axios](https://axios-http.com/) (Models and endpoints auto-generated via [Orval](https://orval.dev/))

## 📦 Getting Started

### Prerequisites

Ensure you have the following installed:
- [Node.js](https://nodejs.org/)
- [pnpm](https://pnpm.io/) (Strictly use `pnpm` for all dependency management)
- [Rust](https://www.rust-lang.org/) (Required for Tauri)
- Any OS-specific dependencies required by Tauri (see [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/))

### Installation

1. Clone the repository (make sure to initialize submodules if applicable):
   ```bash
   git clone --recurse-submodules <repository-url>
   cd AnyWear-Client
   ```

2. Install dependencies:
   ```bash
   pnpm install
   ```

## 🛠️ Scripts & Commands

- `pnpm dev` - Run the development server (Web)
- `pnpm tauri dev` - Run the Tauri Desktop application
- `pnpm build` - Compile TypeScript and build the Vite project for production
- `pnpm tsc --noEmit` - Run strictly type checking (no emit)
- `pnpm orval` - Regenerate the Service and Agent API clients from their OpenAPI specs. **Must be run after any changes to `api/anywear_openapi.yaml` or `agent-api/anywear_agent_openapi.yaml`.**

### Testing
- `pnpm test` - Run tests in watch mode
- `pnpm test:run` - Run Vitest tests and the explicitly listed build-identity/publication Node tests once
- `pnpm test:browser` - Run Client-owned Playwright browser integration tests with mocked service boundaries
  - **Important:** Before running browser tests for the first time, install Chromium with `pnpm exec playwright install chromium`.
  - Scenarios mock API/image/upload boundaries and fail unexpected external calls; the test server fixes the API origin to localhost:3000.
  - `AnyWear-E2E` owns the cross-repository system test pipeline and versioned compatibility pins.

### Workflow entries

Client exposes four workflow entries, two of which — `release.yml` and
`client-beta-apk.yml` — carry a manual dispatch surface, so the entries are not one
per trigger class. `check.yml` is the automatic check: it runs on `pull_request`
and the merge queue's `merge_group`, both for `main`. `release.yml` is the Beta web
handoff entry — it runs on a merge to `main` and on a manual dispatch, which
supplies the three required interface values; it builds and verifies the bundle and
hands it to `AnyWear-Infra`'s `publish-client`, which performs the publication.
`client-release.yml` is the tagged client
binary publication entry: only a lightweight `client-vX.Y.Z` tag starts it, and it
has no manual dispatch surface. `client-beta-apk.yml` is the merge-triggered Beta
Android entry: it builds and signs a Beta APK, verifies its signature, and uploads
it as the run's own 30-day artifact, creating no tag and no release on a merge; its
manual dispatch may publish that run's bytes as one `client-beta.<n>` prerelease.
`build.yml`, `test.yml`, `browser.yml` and `tauri-smoke.yml` are `workflow_call`
implementations, not entries.

| Entry | Trigger | Manual | Purpose |
| --- | --- | --- | --- |
| [`check.yml`](.github/workflows/check.yml) | `pull_request` / `merge_group` for `main` | no | Build, unit tests, mocked browser integration |
| [`release.yml`](.github/workflows/release.yml) | push to `main`; `workflow_dispatch` (three required interface values) | yes | Build, verify and hand the Beta web bundle to `AnyWear-Infra`, which publishes it |
| [`client-release.yml`](.github/workflows/client-release.yml) | push of a lightweight `client-vX.Y.Z` tag | no | Build, sign and verify the Windows/macOS/Android binaries, assemble `SHA256SUMS` with one attestation, and publish the formal `client-vX.Y.Z` release as an immutable non-pre-release that holds Latest |
| [`client-beta-apk.yml`](.github/workflows/client-beta-apk.yml) | push to `main`; `workflow_dispatch` (no inputs) | yes | Build, sign and verify a Beta APK as the run's own 30-day artifact; a dispatch may publish that run's bytes as one `client-beta.<n>` prerelease, never a `client-v*` tag or a formal release |

### Beta web handoff

See the [Beta handoff runbook](docs/beta-web-publication.md) for the reviewed
interface constants and their manual overrides, the `bundle-manifest.json` digest, the
build/verify/handoff job sequence, and what a green Client run does and does not prove:
`AnyWear-Infra` owns the live-interface refusal, the S3 sync, the CloudFront
invalidation, the publication record and the post-publication smoke. The Client holds
no AWS credential.

### Client binary publication

See the [Client release runbook](docs/client-release.md) for the lightweight tag
contract, the eight-job pipeline, the nine platform signing secrets, download and
attestation verification, the withdrawal classes and the rollback rule. Each
release's committed notes live under [`docs/client-release-notes/`](docs/client-release-notes/).

### CI credentials

See the [CI credentials](docs/source-ci-credentials.md) note for the three App
credentials the workflows hold — the two source-CI specification tokens (Service API
and Agent API) and the `AnyWear-Infra` handoff token — the repositories each may
reach, the nine repository-scoped signing secrets (the four `ANDROID_*` names are
read by both packaging workflows, the other five by one job each), and what happens
when one is unavailable.

## 🏗️ Project Structure

- `src/api/`: API integration layer. Includes auto-generated Service models and endpoints from Orval, the Agent target under `src/api/agent/`, and a custom Axios instance (`custom-instance.ts`).
- `src/components/`: Reusable, generic UI components (buttons, modals, inputs).
- `src/layouts/`: Global wrapper components (e.g., `AuthLayout`, `MainLayout`).
- `src/pages/`: Route-specific page components (grouped by feature).
- `src/store/`: Zustand state management stores (e.g., `authStore.ts`).
- `src-tauri/`: Rust backend specifically for Tauri desktop/mobile system bindings.
- `api/`: Git submodule containing the published Service OpenAPI spec.
- `agent-api/`: Git submodule containing the published Agent OpenAPI spec.

## 🔗 Related Repositories

- **AnyWear-Service**: The backend service (Node.js/Hono/Drizzle).
- **AnyWear-E2E**: Cross-repository Playwright system tests.
- **api**: A Git submodule utilized by this application for metadata management (OpenAPI definitions).
