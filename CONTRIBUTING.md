# Contributing

NEXUS AI is under active development. Prefer focused changes with a reproducible problem statement and regression coverage.

## Before changing code

1. Read the [README](README.md), [engineering notes](docs/ENGINEERING.md), and the relevant domain module.
2. Use a dedicated development/test database with separate owner/runtime roles.
3. Keep external delivery disabled. Mock provider calls in tests.
4. Do not remove existing work or rewrite unrelated modules to make a local check pass.

## Standards

- Keep business rules in domain services and validate external inputs at the boundary.
- Use parameterized SQL and tenant-scoped transactions. Do not bypass RLS or broaden runtime privileges.
- Keep tokens and credentials out of responses, audit metadata, logs, tests, and committed configuration.
- Distinguish queued, accepted, delivered, failed, and unknown outcomes.
- Keep spend, publishing, data-sharing, and live-send boundaries explicit.
- Add ordered SQL migrations for schema changes; do not silently rewrite an applied migration to change its meaning.
- Document scaffold-only behaviour and provider requirements rather than describing them as live features.

## Validation

Run `npm run build`, `npm run test:unit`, and the frontend typecheck/lint. Run affected integration suites against a disposable migrated database. State which checks ran and which could not run in the pull request.

Check `git diff --check` and review staged filenames before committing. `.env`, `output/`, `tmp/`, generated builds, dependencies, and customer data do not belong in a pull request.

Use [private security reporting](SECURITY.md) for credential exposure, cross-tenant access, or other exploitable findings.
