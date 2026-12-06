# Email delivery and address verification

Berserk Market sends transactional email through SMTP using Nodemailer. SMTP credentials are read only from the local `.env` file and must never be committed.

## Local setup

1. Copy `.env.example` to `.env` in this directory.
2. Set `APP_BASE_URL` to the public HTTPS origin of the running site (for local development, `http://localhost:3000` is accepted).
3. Obtain SMTP host, port, username, password/app-password and sender address from the selected mail provider.
4. Fill in `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`.
5. Restart the Node.js application.

Common SMTP modes:
- Port 465: `SMTP_SECURE=true` (implicit TLS).
- Port 587: `SMTP_SECURE=false` (STARTTLS is required).

Do not put mailbox passwords, app passwords, recovery codes, or seed phrases in source code, GitHub commits, issues, or chat messages. The repository ignores `.env`; only the placeholder `.env.example` belongs in Git.

## Email address changes

- The user must be signed in and provide the current password. If TOTP is enabled, a fresh TOTP or one-time recovery code is required. Root sessions additionally require their normal WebAuthn proof.
- Verification tokens are random, single-use, expire after 30 minutes, and only their SHA-256 hashes are stored.
- A GET request to a verification link displays a confirmation form without consuming the token. This avoids link scanners accidentally confirming an address. The token is consumed only after the user submits the form.
- The current primary email remains active until the new address is confirmed.
- The old primary address receives a security notice after a successful change.
- Primary and recovery email addresses cannot be shared across accounts.
- If SMTP or `APP_BASE_URL` is not configured, the request fails closed and no email address is changed.

CI tests the protected API boundary and verifies that email changes are safely unavailable when SMTP is not configured. It does not send real email.
