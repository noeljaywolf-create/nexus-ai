# UI notification strategy

- **`Alert`** — use for persistent/inline feedback that belongs in page context: errors, warnings, important info, and form/section success confirmations the user should see where they acted. Errors and warnings must remain visible (do not hide failures). Use `dismissible` only when dismissing does not hide an unresolved problem.
- **`useToast()`** — use for transient, non-blocking success confirmations when inline feedback would be noisy or awkward (e.g. background saves). Never use toasts for errors, warnings, or anything requiring user action/attention.
- **No ad-hoc banners** — do not create custom `bg-*-50 border ...` notification divs; use `Alert` so styling, roles (`alert`/`status`), and accessibility are consistent.
- **Severity honesty** — never show errors as success or success as errors. Pick the variant that matches the outcome.

`ToastProvider` is mounted in `app/layout.tsx`. Import from `@/components/ui`.
