# AGENTS.md

Guidance for coding agents modifying this repository.

## Project Goal

Keep this application a small desktop Sentry issue viewer. Do not add frameworks, services, credential persistence, or abstraction layers without a concrete need.

## Architecture Boundaries

- `index.html`, `src/main.js`, and `src/styles.css` own the UI. The frontend handles only DOM rendering, view state, events, and IPC calls.
- `src-tauri/src/lib.rs` owns credentials, input validation, Sentry API access, error mapping, wire models, and Tauri commands.
- `src-tauri/src/main.rs` only starts the library. Keep application bootstrap logic in `lib.rs` to preserve the Tauri structure.
- `src-tauri/tauri.conf.json` owns window, build, CSP, and bundle configuration.
- `src-tauri/capabilities/default.json` owns desktop permissions. Add permissions only when a feature requires them.
- Never edit `dist/`, `src-tauri/target/`, or `src-tauri/gen/schemas/` manually; they contain generated or build artifacts.

## Critical Invariants

- Never write a Sentry token to disk, logs, the DOM, error messages, fixtures, documentation, or commits.
- Keep the token in the Rust backend. It may only come from in-memory state or `SENTRY_AUTH_TOKEN`.
- Validate every input used in a Sentry URL on the backend before making a request.
- The frontend must never call the Sentry API directly or receive the token through IPC.
- Open external URLs through `@tauri-apps/plugin-opener`; keep its capability permission narrow.
- Render remote data as text using `textContent` unless the markup is entirely static. Never insert Sentry data into `innerHTML`.
- Preserve the `is:unresolved` query and limit of 50 unless product requirements change them.
- User-facing UI and error messages currently use Indonesian; preserve that language unless localization is explicitly requested.

## Change Workflow

1. Read the relevant frontend flow and Rust command before editing.
2. Make the change in the layer that owns the affected invariant.
3. Do not modify generated files or build artifacts.
4. Run the smallest checks that cover the change.

## Commands

```bash
npm install
npm run dev
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo check --manifest-path src-tauri/Cargo.toml
```

`npm run frontend:dev` is useful only for limited visual work. IPC commands fail in a regular browser, so verify complete behavior through `npm run dev`.

No test or lint script is configured. When adding nontrivial logic, add tests near its owner: Rust unit tests in the relevant module, or frontend tests using tooling approved for this project.

## Credential Check

Before finishing, scan source and configuration files without printing potential values:

```bash
rg -l -i --hidden -g '!node_modules/**' -g '!src-tauri/target/**' -g '!dist/**' -g '!.git/**' \
  '(api[_-]?key|secret|password|private[_-]?key|access[_-]?token|auth[_-]?token|BEGIN .*PRIVATE KEY)'
```

References to `SENTRY_AUTH_TOKEN`, the UI password field, and bearer authentication code are expected. Literal token values, `.env` files, private keys, or other credentials are not. Never print credential contents in tool output or reports.

## Definition of Done

- Requested behavior works through the Tauri application.
- Relevant builds and checks pass, or environment blockers are reported precisely.
- Credential scanning finds no secret values.
- Documentation is updated when commands, structure, permissions, or user-facing behavior change.
