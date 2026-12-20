# Doscientos Audit

- Provider-neutral core and Supabase adapter, coordinated versions. No React or Auth dependency.
- Keep catalog and permissions app-specific; SQL default-deny. Never log entire rows or sensitive payloads by default.
- All changes must pass pnpm release:check. SQL changes require regression tests under synthetic roles/scopes.
- Do not apply migrations to customer projects or publish without authorization. Never place secrets in repository.
- Changes to migration contracts require versioned follow-up SQL once released; do not silently modify installed migrations.
- Keep own as the default read view. Managers explicitly request team, only after a fresh server-side membership/permission check. No app UI or caller filter can expand access.
- Field modes (value, marker, exact decimal) must agree in TypeScript and SQL. Do not copy confidential content to audit.
