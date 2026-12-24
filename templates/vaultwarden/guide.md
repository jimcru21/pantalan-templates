# Vaultwarden operator guide

**Unreleased blueprint; not a working Pantalan installer.** Public registration and the admin panel are disabled. This entry does not configure mail or create a first account. Do not deploy it for new users until secure onboarding is available.

## Configuration

- Select a Project for grouping and private access, and explicitly select an App Node with enough space for your vault, attachments and growth. The Volume lives with the App on that Node. Edit the suggested App name if needed.
- The image pins the [stable 1.38.0 release](https://github.com/dani-garcia/vaultwarden/releases/tag/1.38.0) by the [Docker Hub image index digest](https://hub.docker.com/r/vaultwarden/server/tags?name=1.38.0). Vaultwarden serves HTTP on internal port `80` and uses SQLite in its App-owned `/data` Volume. There is no separate Database. Do not expose the container port directly to the Internet.
- Point the hostname's DNS at the serving HTTPS Domain and confirm that it presents a valid certificate. Set `DOMAIN` from that Domain's HTTPS origin (for example `https://vault.example.com`, with no path). The proxy must serve that hostname over TLS and forward to App port `80`; see the upstream [reverse proxy examples](https://github.com/dani-garcia/vaultwarden/wiki/Proxy-examples).
- The blueprint declares an HTTP GET to `/alive` on the App as its intended readiness signal. Pantalan does not execute this declared check today; a generic upstream HTTP response is not proof of readiness.
- Keep `SIGNUPS_ALLOWED=false` and leave `SIGNUPS_DOMAINS_WHITELIST` unset; [a whitelist overrides the signup restriction](https://github.com/dani-garcia/vaultwarden/wiki/Disable-registration-of-new-users). Leave `ADMIN_TOKEN` and `DISABLE_ADMIN_TOKEN` unset. Check any restored `config.json` for overrides: admin settings stored there can supersede environment variables. Do not enable the admin panel without [secure authentication](https://github.com/dani-garcia/vaultwarden/wiki/Enabling-admin-page), or enable public signup to work around missing onboarding.

## Backup and restore

**Persistence is not a backup.** Replacing the container with its Volume attached retains the data. Deleting the App or its Volume deletes that data; recover it from a separate backup. Keep encrypted backups outside the App Node and test restores regularly.

1. Stop the App and ensure nothing else is writing to `/data`. Copy the complete Volume to a dated backup while stopped, preserving file ownership and permissions. Include `db.sqlite3` and its matching `db.sqlite3-wal` if present, plus attachments, Sends, configuration and RSA keys. SQLite's `db.sqlite3-shm` can be recreated. Protect the backup and any separately stored deployment settings or credentials against unauthorized access.
2. If using SQLite's online `.backup` instead, it produces a consistent database but does not capture attachments, Sends, keys or configuration. Quiesce writes while capturing both the database and those files to keep them from the same point in time. Never copy a live SQLite database file in isolation.
3. For restore, keep the target App stopped. Preserve its current Volume separately; restore the chosen backup to an empty Volume at `/data`, with the original permissions and the same pinned image and compatible settings. Restore a matching SQLite database and WAL together for a file-copy backup; do not carry over any stale WAL when restoring an online SQLite backup. Check restored configuration for unsafe overrides before starting the App. Confirm `/alive`, then verify access and attachment retrieval with an existing account in an isolated restore test before relying on the backup.

See the upstream [backup and restore guide](https://github.com/dani-garcia/vaultwarden/wiki/Backing-up-your-vault) for details.

## Upgrades and troubleshooting

- A Catalog refresh never changes existing Apps, their settings, or their images. To upgrade deliberately, read the [upstream release notes](https://github.com/dani-garcia/vaultwarden/releases), check client compatibility and migration notes, and take a verified pre-upgrade backup. Test the new image on a restored copy before changing the App. If a migration has run, roll back with the old image **and** the matching pre-upgrade backup, not by using the old image against a migrated database.
- For a certificate warning, check DNS, the hostname and the serving certificate before entering any credentials. For a proxy error, check routing to port `80`, the App logs, and the `/alive` response. For SQLite errors or an unexpectedly empty vault, stop before retrying writes; check that the correct Volume is mounted at `/data`, that the App can write to it and that the Node has free space. Redact secrets and personal data from shared logs.
- An unavailable `/admin` or inability to sign up is expected in this intermediate entry. Do not remove the restrictions to troubleshoot. This entry declares neither SMTP nor account invitation setup.

## Icon

Original icon by Pantalan Templates contributors; licensed under the repository's MIT license. It is not the upstream project logo.
