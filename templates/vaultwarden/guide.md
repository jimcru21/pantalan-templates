# Vaultwarden operator guide

**Declarative blueprint, not a working Pantalan installer.** The Catalog does not create resources, generate passwords, send mail or invite users. A future installer must apply these settings before first startup and must not fall back to unauthenticated admin access or open registration.

## Configuration

- Select a Project for grouping and private access, and explicitly select an App Node with enough space for your vault, attachments and growth. The Volume lives with the App on that Node. Edit the suggested App name if needed.
- The image pins the [stable 1.38.0 release](https://github.com/dani-garcia/vaultwarden/releases/tag/1.38.0) by the [Docker Hub image index digest](https://hub.docker.com/r/vaultwarden/server/tags?name=1.38.0). Vaultwarden serves HTTP on internal port `80` and uses SQLite in its App-owned `/data` Volume. There is no separate Database. Do not expose the container port directly to the Internet.
- Point the hostname's DNS at the serving HTTPS Domain and confirm that it presents a valid certificate. Set `DOMAIN` from that Domain's HTTPS origin (for example `https://vault.example.com`, with no path). The proxy must serve that hostname over TLS and forward to App port `80`; see the upstream [reverse proxy examples](https://github.com/dani-garcia/vaultwarden/wiki/Proxy-examples).
- The blueprint declares an HTTP GET to `/alive` on the App as its intended readiness signal. Pantalan does not execute this declared check today; a generic upstream HTTP response is not proof of readiness.
- Keep `SIGNUPS_ALLOWED=false` and leave `SIGNUPS_DOMAINS_WHITELIST` unset; [a whitelist overrides the signup restriction](https://github.com/dani-garcia/vaultwarden/wiki/Disable-registration-of-new-users). Do not set `DISABLE_ADMIN_TOKEN`. Check effective settings, not just environment variables: a restored `/data/config.json` or settings saved in `/admin` can override them.
- In advanced SMTP settings, supply your provider's SMTP hostname and an authorized sender email address. Use **STARTTLS on port 587** (`starttls`, the default) or **implicit TLS on port 465** (`force_tls`). Do not choose plaintext or disable certificate or hostname checks. If the relay requires authentication, supply both its username and a provider-issued SMTP password or app password. Omit both only for a trusted relay that authorizes this App without a login. See [Vaultwarden's SMTP guide](https://github.com/dani-garcia/vaultwarden/wiki/SMTP-Configuration).

## Protected admin access and the first vault account

1. The future installer generates a fresh random admin password locally for this installation, shows it to you once, and configures only its salted Argon2id PHC hash as `ADMIN_TOKEN`. Save the displayed password in an existing secure password manager or another protected store outside the new vault. Treat SMTP passwords, invitation links and the PHC hash as sensitive too; keep them out of source, logs, screenshots and support requests.
2. Verify the hostname and the certificate over HTTPS before entering the admin password at `/admin`. The admin password signs into the **server administration panel**, not the web vault. It does not create a vault account or unlock one.
3. Use **Send test email** in the admin panel's SMTP settings. Confirm receipt in a mailbox you control, not just SMTP acceptance. Then use **Invite User** in the protected panel to invite the first user's exact email address.
4. The recipient opens the link from their own mailbox, verifies it uses the intended HTTPS origin, and sets a separate vault master password. Sign into the web vault with that email and master password, not the admin password.

If you lose the admin password, it cannot be recovered from the hash. With authorized access to the deployment settings, create a fresh random password locally and replace the old `ADMIN_TOKEN` with its [Argon2id PHC hash](https://github.com/dani-garcia/vaultwarden/wiki/Enabling-admin-page#secure-the-admin_token). Remove conflicting overrides, recreate or restart the App as needed, and confirm the new password over HTTPS. This does not reset vault passwords or immediately revoke existing admin sessions; if a session may have been exposed, restrict access to `/admin` and follow [upstream session invalidation guidance](https://github.com/dani-garcia/vaultwarden/wiki/Enabling-admin-page#session-management).

## Backup and restore

**Persistence is not a backup.** Replacing the container with its Volume attached retains the data. Deleting the App or its Volume deletes that data; recover it from a separate backup. Keep encrypted backups outside the App Node and test restores regularly.

1. Stop the App and ensure nothing else is writing to `/data`. Copy the complete Volume to a dated backup while stopped, preserving file ownership and permissions. Include `db.sqlite3` and its matching `db.sqlite3-wal` if present, plus attachments, Sends, configuration and RSA keys. SQLite's `db.sqlite3-shm` can be recreated. Protect the backup and any separately stored deployment settings or credentials against unauthorized access.
2. If using SQLite's online `.backup` instead, it produces a consistent database but does not capture attachments, Sends, keys or configuration. Quiesce writes while capturing both the database and those files to keep them from the same point in time. Never copy a live SQLite database file in isolation.
3. For restore, keep the target App stopped. Preserve its current Volume separately; restore the chosen backup to an empty Volume at `/data`, with the original permissions and the same pinned image and compatible settings. Restore a matching SQLite database and WAL together for a file-copy backup; do not carry over any stale WAL when restoring an online SQLite backup. Check restored configuration for unsafe overrides before starting the App. Confirm `/alive`, then verify access and attachment retrieval with an existing account in an isolated restore test before relying on the backup.

See the upstream [backup and restore guide](https://github.com/dani-garcia/vaultwarden/wiki/Backing-up-your-vault) for details.

## Upgrades and troubleshooting

- A Catalog refresh never changes existing Apps, their settings, or their images. To upgrade deliberately, read the [upstream release notes](https://github.com/dani-garcia/vaultwarden/releases), check client compatibility and migration notes, and take a verified pre-upgrade backup. Test the new image on a restored copy before changing the App. If a migration has run, roll back with the old image **and** the matching pre-upgrade backup, not by using the old image against a migrated database.
- For a certificate warning, check DNS, the hostname and the serving certificate before entering any credentials. For a proxy error, check routing to port `80`, the App logs, and the `/alive` response. For SQLite errors or an unexpectedly empty vault, stop before retrying writes; check that the correct Volume is mounted at `/data`, that the App can write to it and that the Node has free space. Redact secrets and personal data from shared logs.
- If `/admin` is unavailable or rejects the password, check that the App received a valid Argon2id PHC hash without extra quoting or interpolation and that `/data/config.json` does not override it. Never set a plaintext token or disable admin authentication to regain access.
- If a test message or invite is missing, check the SMTP host, port and TLS mode, network egress, credential pair, provider sender authorization, delivery logs and the recipient's spam or quarantine folder. Keep SMTP enabled, troubleshoot without logging credentials, and confirm the test message arrives before retrying. Resend a pending invitation through the panel, or issue a new one if it was never created. Do not enable public signup, use a signup whitelist, disable SMTP, or tell the user to register using only an invited address: require the emailed link.

## Icon

Original icon by Pantalan Templates contributors; licensed under the repository's MIT license. It is not the upstream project logo.
