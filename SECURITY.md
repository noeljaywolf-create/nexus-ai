# Security policy

NEXUS AI is an active-development project, not a security-certified or audited production service. Security controls and remaining limitations are documented in [Engineering notes](docs/ENGINEERING.md) and [Operations](docs/OPERATIONS.md).

## Reporting a vulnerability

Please do not publish credentials, customer records, exploitable cross-tenant examples, or raw webhook payloads in public issues.

Use the repository's **Security → Report a vulnerability** private reporting feature if available. If private reporting is unavailable, contact the repository owner through a private channel to arrange disclosure before sharing sensitive details. This project does not promise a response-time SLA or bug bounty.

Include affected code/version, a minimal synthetic reproduction, expected behaviour, observed impact, and whether any credentials or customer data may have been exposed.

## Credential exposure

Revoke/rotate exposed provider tokens and application secrets first. Removing a file from the latest commit does not remove it from Git history or third-party logs. Do not rotate the encryption key without planning how existing encrypted records will be migrated.

## Operational responsibility

- Keep runtime roles restricted and database-owner credentials separate.
- Use managed secret storage, HTTPS, backups, retention controls, and access-controlled logs in production.
- Complete provider reviews and consent requirements before onboarding external businesses.
- Treat browser token storage, process-local rate limiting/caches, and OAuth replay/session revalidation as documented hardening areas.
- Validate each live connector in staging. Passing mocked tests does not establish production readiness.
