# Account settings and personal data

## Profile

The account dashboard lets an authenticated user update a display name (2–32 characters) and a short biography (up to 240 characters). These are presentation fields only. The immutable numeric account ID remains the account identity; changing an email address or profile name does not create a new account or detach orders and history.

## Export account data

The **«Скачать данные аккаунта»** control downloads a JSON copy through `GET /api/auth/export`.

The export includes:
- account ID, role, registration and email verification/change timestamps, profile fields, login-lock and 2FA status;
- orders linked to the account;
- session and browser-connection metadata, including device labels, user-agent strings, IP addresses, timestamps and revocation state;
- security event history and security notifications;
- passkey metadata (not credential IDs or public keys);
- pending email-change request metadata.

The endpoint requires an authenticated session and is rate limited to three exports per hour. It returns only the requesting user's rows. The export intentionally excludes password hashes, TOTP secrets, recovery-code hashes, passkey public keys, session/browser tokens, email-verification tokens and password-reset tokens.

The downloaded JSON contains personal information and order history. Store it securely and do not share it publicly. This export is a copy; it does not change or delete data on the server.

## Verification

CI checks that the export endpoint rejects unauthenticated requests, returns the authenticated user's profile and expected collections, and does not include known credential/secret fields. The CI test uses a temporary test account and does not export production data.
