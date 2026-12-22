# Court Reserve Event Auto-Booker

Always-on service that logs into the CourtReserve **member portal** for org `13564` and registers you for matching recurring events as soon as the **10-day** booking window opens.

**Primary runtime:** OpenShift ([`deploy/openshift/`](deploy/openshift/)). Mac host / Podman are Cloudflare fallbacks for local use.

## Programs (default)

Configured in [`config/programs.yaml`](config/programs.yaml):

| Day | Program | Time |
| --- | --- | --- |
| Monday | Set Partners | 7:00–9:00 PM |
| Wednesday | Fall DUPR League (both sessions) | 5:00–7:00 PM |
| Thursday | Ruler of the Court | 5:00–7:00 PM |

Calendar: https://app.courtreserve.com/Online/Calendar/Events/13564

## Quick start (OpenShift GitOps — preferred)

Uses OpenShift GitOps (Argo CD), same pattern as `subscriber-manager` on this lab.

```bash
cp .env.example .env   # set COURTRESERVE_EMAIL / COURTRESERVE_PASSWORD

# One-time: Secret (not in Git) + Argo Application
oc create namespace court-booker --dry-run=client -o yaml | oc apply -f -
set -a; source .env; set +a
oc create secret generic court-booker-creds -n court-booker \
  --from-literal=COURTRESERVE_EMAIL="$COURTRESERVE_EMAIL" \
  --from-literal=COURTRESERVE_PASSWORD="$COURTRESERVE_PASSWORD" \
  --dry-run=client -o yaml | oc apply -f -
oc apply -f deploy/argocd/application.yaml

# After Argo syncs manifests, build the image once (or rely on BuildConfig triggers)
oc start-build court-booker -n court-booker --follow
```

Push to `main` updates manifests via Argo. Details: [`deploy/openshift/README.md`](deploy/openshift/README.md).

```bash
oc get route -n court-booker
# UI Route → dashboard
# noVNC Route → Cloudflare / login bootstrap (same pod egress)
```

Manual/non-GitOps helper (binary build): `./scripts/oc-deploy.sh`

### First login on the cluster

Cloudflare clearance is IP-bound. Mint it from the pod:

1. Open the **noVNC** Route (`/vnc.html` if needed) and click **Connect**.
2. Run headed login inside the pod:

```bash
oc exec -it deploy/court-booker -n court-booker -- \
  env HEADLESS=false DISPLAY=:99 node dist/bootstrap-login.js
```

3. In noVNC, clear Cloudflare and finish member login if prompted.
4. Open the **UI** Route → credential light should go green → **Refresh** for My Bookings.

If Refresh shows empty bookings and logs say Cloudflare blocked `Bookings/List`, re-run the headed bootstrap — clearance is IP/path sensitive.

Details: [`deploy/openshift/README.md`](deploy/openshift/README.md).

## Mac host fallback

If you need a laptop-side booker while the cluster session is cold:

```bash
./scripts/run-host.sh          # HEADLESS=false PERSISTENT_PROFILE=true
./scripts/chrome-login.sh --profile default
```

UI: [http://127.0.0.1:8787](http://127.0.0.1:8787)

## Podman (local container)

Cloudflare is happier when container browser traffic egresses through your Mac. Run a tiny host CONNECT proxy, then Podman:

```bash
cp .env.example .env
mkdir -p data
npm run login -- --profile default
./scripts/install-host-proxy-launchagent.sh
./scripts/run-podman.sh
```

```bash
podman logs -f court-booker
podman rm -f court-booker
```

## Multi-account profiles

Each **profile** is a separate CourtReserve login (own email/password, session, selections). Program rules stay shared in `programs.yaml`.

1. Add people in [`config/profiles.yaml`](config/profiles.yaml) (each with `emailEnv` / `passwordEnv`).
2. Put those env vars in `.env` (see `.env.example`).
3. Interactive login per person (Mac or in-cluster bootstrap with `--profile`).

Legacy single-account setup keeps working: profile `default` uses `COURTRESERVE_EMAIL` / `COURTRESERVE_PASSWORD`.

```bash
npm run book-once -- --profile jordan
npm run book-once
```

## Local run (without container)

```bash
npm install
npx playwright install chromium
cp .env.example .env
npm run book-once
npm run dev
```

## Web UI

Dashboard on port **8787** (Route on OpenShift, localhost on Mac):

- **Profile switcher** — one CourtReserve account at a time
- **Recurring programs** — master on/off for each auto-book rule (per profile)
- **Upcoming sessions** — check sessions you want in the booking queue
- **Already booked** — confirmed registrations (booker results + My Bookings scrape)
- **Refresh from CourtReserve** — login + scrape calendar / bookings for the active profile

Selections persist under `data/profiles/<id>/` (PVC on OpenShift).

## How scheduling works

- Target date = **today + `bookingWindowDays`** (default 10) in `timezone`
- Around `windowOpenTime` (default `08:00` club-local), the worker **burst-polls** every `burstIntervalSeconds` for `burstDurationMinutes`
- Each burst runs a booking pass for every **enabled** profile that has selected programs for that weekday
- Outside that window it idles for `idleIntervalMinutes`
- A pass also runs on start so a reboot can catch up (`SKIP_STARTUP_BOOKING=true` to skip)

## Notifications (optional)

Set `NTFY_URL` in `.env` / Secret to an [ntfy](https://ntfy.sh) topic URL for success/failure pushes.

## Payment

If registration opens checkout, the booker clicks **Pay** using a **saved payment profile** (`attemptPayment: true`). Failures log `payment_required`.

## Notes

- Uses member UI automation (Playwright), not the club admin API.
- Keep `.env` private; never commit credentials. PVC session data is not in GitHub.
- Automating the portal may conflict with CourtReserve terms — use only for your own account.
