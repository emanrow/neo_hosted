> [CLAUDE.md](../CLAUDE.md) > Auth and users

# Auth and users

The desktop app has one writer and no sign-in. The hosted edition adds the smallest account system that keeps "books are plain files" true of the people too.

## Sign-in

- **Passwords** are scrypt hashes (`web/lib/auth.js`), parameters recorded in the stored string (`scrypt$N$r$p$salt$hash`) so they can be raised later and old hashes still verify. Minimum 8 characters.
- **Sessions** are signed tokens in an HttpOnly, SameSite=Lax cookie (`neo_session`), `userId.expiry.hmac`, good for 30 days. Nothing is stored server-side: a restart signs nobody out, and rotating `NEO_SESSION_SECRET` signs everybody out.
- **Throttle**: ten wrong passwords from one address or for one email close the door for fifteen minutes (`LoginThrottle`, in memory; a restart forgives). The client address comes from `X-Forwarded-For` only when `trustProxy` is on.
- **CSRF**: `/auth/*` and `/api/*` POSTs must be same-origin by `Sec-Fetch-Site` (or `Origin` on older browsers). API bodies are JSON, which a cross-site form cannot send.
- **Secure cookies** are set when the request is TLS or the trusted proxy says `X-Forwarded-Proto: https`.
- **Language**: nobody is signed in yet, so the sign-in page and every `/auth/*` error follow the browser's `Accept-Language` when NEO speaks it, English otherwise (`visitorLanguage` in `server.js`, strings in `web/locales/`), and so do the confirmation and reset emails that request sends.

## Signup policy

`NEO_SIGNUP` is `open`, `invite` (a shared `NEO_INVITE_CODE`, compared in constant time) or `closed`. Whatever the setting, the very first account can always be created, so a fresh deployment has an owner. There is no admin role yet; see [backlog.md](backlog.md).

## Email

Email is on when `RESEND_API_KEY` is set (with `NEO_MAIL_FROM` and `NEO_PUBLIC_URL`; [deployment.md](deployment.md#environment)). `web/lib/mail.js` is the only file that knows the provider is [Resend](https://resend.com); `server.js` asks `mailer.enabled` and calls `send`. With email off, nothing below exists: signup signs straight in and "Forgot your password?" answers that reset is not set up here.

- **Confirming an address.** A new account is created with `emailVerifiedAt: null` and the page says to check your email; no cookie is set. The link, `GET /auth/verify?token=`, marks the address confirmed, signs the writer in and lands on the shelf. Signing in with the right password before confirming refuses with a fresh link; signing up again with the same password while waiting also resends it, so a lost email is never a lost account. Accounts made before email was on have no `emailVerifiedAt` and count as confirmed.
- **Resetting a password.** `POST /auth/forgot { email }` always answers ok, so the form cannot be used to find out who writes here; when the address has an account, a link to `/login?reset=<token>` goes out. The sign-in page opens in reset mode, and `POST /auth/reset { token, password }` sets the new password, confirms the address (opening the link proved it) and signs in.
- **The links** are signed tokens like sessions, `purpose.userId.expiry.stamp.hmac`, with the HMAC key derived from the session secret per purpose by HKDF, so a confirmation link can never pass as a session or a reset. The stamp is a digest of the state the link should die with: for a reset, the password hash, so the link works once and a replay is refused. Confirmation links last a day, reset links an hour. Nothing is stored server-side.
- **Ration.** Five emails to one address, twenty from one client, per fifteen minutes (`LoginThrottle` again). Past that, 429.
- **Messages** are plain text with one link each; the writer's mail client renders them. They are written in the language of the browser that asked (`mail.js` takes `visitorLanguage(req).t`), English when NEO does not speak it. Feedback to the owner stays English.

## Where users live

Two stores, one contract (`web/lib/user-store.js`): `count`, `findByEmail`, `findById`, `create`, `setPasswordHash`, `markEmailVerified`, and `update` behind the last two. Every method may return a promise and `server.js` awaits them all. Ids are random (`u-<hex>`), so an email change never moves a library folder.

- **`PgUserStore`**, when `DATABASE_URL` is set: a `users` table in Postgres, created by the migration runner in `web/lib/db.js` on boot (`schema_migrations` records what ran). The hosted site uses this. More than one server instance, thousands of writers, invitations, roles and an audit trail all fit here; the revision log, the libraries and their branches are tables beside it ([architecture.md](architecture.md#where-a-writers-words-live)).
- **`JsonUserStore`**, otherwise: `<NEO_DATA_DIR>/users.json`, right for a laptop or a household.

**Moving from the file to the table** needs no step from the owner: on the first boot with `DATABASE_URL` set, an existing `users.json` is imported into an empty table with the same ids and password hashes, then renamed `users.json.imported-<date>` on the volume so a later boot leaves it alone. The deploy log says `users: postgres (N imported from users.json)`. If the table already has anyone, the file is renamed untouched and nothing moves. Each writer's library folder is imported the same way, once, on the first boot that finds their rows empty.

## API keys at rest

A writer's cover-art key (`secret:set` / `secret:has` / `cover:paint`) is stored in their own `secrets.json`, outside the library folder, encrypted with AES-256-GCM under a key derived from `NEO_SESSION_SECRET` by HKDF (`web/lib/secrets.js`). The desktop uses the OS keychain for the same job. Rotating the secret makes stored keys unreadable, which is the honest outcome: writers paste theirs in again. Nothing from `secrets.json` ever enters a library, a backup zip, or a download.

## Widget tokens

A Home Screen widget on a writer's phone shows their words for today, the book's total and both goals. It cannot hold a cookie and should never hold a password, so it has a key of its own, handed over by a pairing (`web/lib/widget-store.js`, the `/widget/*` routes in `server.js`):

1. The widget asks `POST /widget/pair` for a six-letter code (no 0/O or 1/I/L) and a secret, shows the code, and keeps the secret. Codes last ten minutes and live in memory; a restart only means asking again.
2. The writer types the code into Help → iPhone Widget… (`widget:pair`, cookie and same-origin as every channel). Ten wrong codes in fifteen minutes close that door for a while.
3. The widget asks `POST /widget/claim` with its secret until the answer is `paired`, which carries the token once. From then on `GET /widget/stats` with `Authorization: Bearer <token>` answers `writingStats()` (`web/lib/writing-stats.js`): `dailyGoal`, `dayEndsAt`, and per book `wordCount`, `wordGoal`, `title`, `modified` and the last 60 days of `dailyCounts` as `app.js` keeps them. No chapter is read; the route cannot reach a word.

Only the SHA-256 of a token is stored (`widgets.json` on a laptop, the `widget_tokens` table with Postgres), so the volume or a database dump gives nobody a working key. The dialog lists every paired widget with when it last read, and Unpair deletes its row; the next read answers 401 and the widget shows a new code. Removing an account removes its widgets. "Today" is not computed on the server: the writing day rolls over at the writer's `dayEndsAt` on the writer's clock, and the widget runs on the same phone as the editor, so it does that arithmetic itself from `dailyCounts`.

## The owner's page

`GET /admin` is for the owner: whoever `NEO_ADMIN_EMAILS` names, else the oldest account (the first one made on a fresh deployment). Anyone else, signed in or not, gets Not found, so the page gives nothing away. It lists every account (created, confirmed, books, library size, daily zips, public pages), the server's settings and the volume's size, and offers one action: remove an account, with its address typed back. Removal zips the library as the desktop folder under `removed/` on the volume first, then takes down the account's public pages and history, deletes its rows (or moves its folder under `removed/`) and the user row; the owner cannot remove themself. A line in the server's `neo-errors.log` records who removed whom. It is server-rendered with no script (`web/lib/admin-page.js`), English only.

## Known gaps

- No way to change the email on an account, and no admin surface: the owner removes an account in Railway's Postgres data view (or `users.json` on a laptop).
- Turning email on does not ask existing accounts to confirm; they are trusted as they were.
- The login and email throttles are per process; a restart clears them.
- Rate limits exist only on sign-in and email. Everything else trusts a signed-in writer, as the desktop trusts its one user.
- `GET /s/<token>` is the one page a stranger can read besides sign-in: a snapshot a writer chose to publish (File → Share…). The token is 16 random bytes, the response allows no script and asks search engines not to index, and the writer can take it down at any time; there is no listing of published pages.
