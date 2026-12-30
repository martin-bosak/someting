# Operations

## Server Hardening

Run `scripts/bootstrap-vps.sh` once on a fresh Ubuntu VPS. It installs Docker, enables UFW for SSH/HTTP/HTTPS, enables fail2ban and unattended upgrades, creates `/srv/hosting`, installs helper scripts, and configures basic log rotation plus nightly PostgreSQL dumps.

Keep SSH key-only login configured at the provider/server level. Do not expose the management app on an unguessable hostname as the only protection; it must use a strong `ADMIN_PASSWORD`.

## Resource Limits

This platform targets a 2 vCPU / 4 GB RAM VPS. Keep the base stack small:

- One PostgreSQL container.
- One Caddy container.
- One control-plane container.
- One container per hosted app.

Avoid running heavy log stacks, CI runners, Kubernetes, or full mail filtering on the same VPS. For larger Node/Python apps, prefer building artifacts in GitHub Actions and keeping the VPS deploy step short.

## Storage and Disk

The root disk on a small VPS fills up faster than expected because Docker stores
everything under `/var/lib`:

- `/var/lib/docker` — container metadata and (older setups) image layers.
- `/var/lib/containerd` — on Docker's containerd image store (Docker 25+, the
  default on recent installs) this holds the actual image/layer data and is by
  far the largest consumer. There is **no** `overlay2` directory in that case.

Container logs are capped by `bootstrap-vps.sh`, which writes
`/etc/docker/daemon.json` with `log-driver: json-file` and
`log-opts: { max-size: 10m, max-file: 3 }`. If you provisioned before this was
added, create that file and `systemctl restart docker` (bounces containers).

Old images are pruned daily. Each site deploy rebuilds `site-<slug>-app:latest`
(with `build --pull` it also refreshes the base image) and leaves the previous
image untagged ("dangling"). Nothing removed those, and on 2026-12-06 ~22 GB of
them filled the 40 GB Docker volume. `bootstrap-vps.sh` now installs
`/etc/cron.d/someting-docker-prune` (04:23 daily, dangling images + build cache
older than 7 days, log in `logs/docker-prune.log`) and caps the systemd journal
at 500 MB via `/etc/systemd/journald.conf.d/someting.conf`. Rollback does not
need old images: it re-points `current` and runs `compose up` on the live image.

Site releases live on the root disk under `sites/<slug>/releases` (last 5 kept).
A site whose repository carries large content multiplies that by 5.

**On a small root disk (for example a 38 GB Hetzner root), move Docker storage to
an attached volume.** Do not just set `data-root` — that misses the containerd
data. Bind-mount both directories so no daemon config depends on the path:

```bash
# Volume already formatted + mounted by the provider at /mnt/<VOL> (do NOT run
# their mkfs step — it wipes an already-formatted volume).
systemctl stop docker docker.socket containerd
rsync -aHAX --numeric-ids /var/lib/containerd/ /mnt/<VOL>/containerd/
rsync -aHAX --numeric-ids /var/lib/docker/     /mnt/<VOL>/docker/
mv /var/lib/containerd /var/lib/containerd.old && mkdir /var/lib/containerd
mv /var/lib/docker     /var/lib/docker.old     && mkdir /var/lib/docker
cat >>/etc/fstab <<'EOF'
/mnt/<VOL>/containerd /var/lib/containerd none bind,nofail 0 0
/mnt/<VOL>/docker     /var/lib/docker     none bind,nofail 0 0
EOF
mount /var/lib/containerd && mount /var/lib/docker
systemctl start containerd && systemctl start docker
# Verify all containers are Up, then: rm -rf /var/lib/*.old
```

### Disk full runbook

Symptoms: PostgreSQL crash-loops with `could not write ... No space left on
device`, dependent containers (control-plane, sites) restart in a loop.

```bash
df -h /                       # confirm root is full
docker system df              # images / build cache / reclaimable
journalctl --disk-usage
# Reclaim (safe; does not touch running containers or bind-mounted data):
journalctl --vacuum-size=200M
docker builder prune -f
docker image prune -a -f      # removes only images no container references
# Clear restart back-off once space is free:
docker restart someting-postgres-1 someting-control-plane-1
```

If reclaiming is not enough, add or migrate to a volume as above.

## Backups

`backup-postgres.sh` creates compressed PostgreSQL dumps in `/srv/hosting/backups`. `deploy/backup-offsite.ps1` copies the newest dumps and the site files to a Windows PC every day (see `docs/backup.md`). For a copy that does not depend on that PC, use Hetzner Storage Box, S3-compatible storage, restic, rclone, or another backup tool.

Minimum backup set:

- PostgreSQL dumps.
- `/srv/hosting/sites/*/site.env`.
- `/srv/hosting/sites/*/.env`.
- `/srv/hosting/caddy/sites`.
- This Git repository revision.

## Logs

Start with Docker logs and deploy logs:

```bash
docker logs --tail 250 site-my-site
tail -f /srv/hosting/logs/deploy-my-site.log
```

Add Loki or another log stack only after disk and memory usage are well understood.

## Auto-Deploy, Health, Rollback, Alerts

- GitHub push webhooks can trigger deploys when `GITHUB_WEBHOOK_SECRET` is set. See `docs/github-webhooks.md`.
- Each site should configure a realistic `healthcheck_path` (for example `/` or `/health`).
- Failed health checks after deploy attempt to restore the previous release automatically.
- Retained releases can also be rolled back manually from the site detail page.
- Optional `ALERT_WEBHOOK_URL` sends best-effort JSON alerts for deploy failures, unhealthy rollbacks, and stale backups.
- `/admin/backups`, `/admin/observability`, and `/admin/monitoring` surface backup freshness, runtime health, and live host/traffic metrics without destructive restore buttons.
- `/admin/databases` is a read-only browser for non-system Postgres databases (schemas, tables, row previews). Approximate row counts come from `pg_stat_user_tables` and may lag until `ANALYZE`. Observability includes size / table / row ranking charts for those databases.

## Database Isolation

Use one PostgreSQL instance with separate database users and databases per site:

```sql
create user my_site with password 'change-me';
create database my_site owner my_site;
```

Prefer `POST /admin/databases` or the MCP `provision_database` tool so the control plane creates the role + database and returns a connection string. Database Admin never shows passwords and does not allow writes.

Add MariaDB/MySQL only for apps that cannot be moved to PostgreSQL.
