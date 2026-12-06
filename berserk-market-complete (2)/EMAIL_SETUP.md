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


## Password recovery

- When SMTP and `APP_BASE_URL` are configured, registration sends a verification link to the address used to create the account. Registration itself still succeeds if mail is not configured; the account remains unverified until the address is confirmed.
- The sign-in screen has a **«Забыли пароль?»** action. The server always returns the same public response, whether the account exists or not, to reduce email-address enumeration.
- A reset message is sent only when the account's primary email has been verified and SMTP plus `APP_BASE_URL` are configured. Unverified addresses cannot be used to recover an account.
- Reset links are random, single-use, expire after 30 minutes, and only SHA-256 token hashes are stored. A GET request displays the form but does not consume the token; the token is consumed only when the user submits a new password.
- A successful reset requires a 12–200 character password, revokes every active session, clears pending email-change requests and authentication challenges, and requires a fresh login. The immutable account ID, orders, and history remain unchanged.
- TOTP and recovery codes are deliberately **not disabled** by password recovery. A user with 2FA enabled must still complete 2FA after logging in. Existing passkeys are retained.
- Password recovery does not override the account's deliberate «запрет новых входов» setting. If that setting was enabled, it must be changed from an already trusted active session before the reset, or handled through owner support.
- CI tests the token preview, one-time consumption, password replacement, old-session revocation, rejection of the old password, and login with the new password. CI does not send real email.
