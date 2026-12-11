# Court Reserve Event Auto-Booker

Always-on Podman service that logs into the CourtReserve **member portal** for org `13564` and registers you for matching recurring events as soon as the **10-day** booking window opens.

## Programs (default)

Configured in [`config/programs.yaml`](config/programs.yaml):

| Day | Program | Time |
| --- | --- | --- |
| Monday | Set Partners | 7:00–9:00 PM |
| Wednesday | Fall DUPR League (both sessions) | 5:00–7:00 PM |
| Thursday | Ruler of the Court | 5:00–7:00 PM |

Calendar: https://app.courtreserve.com/Online/Calendar/Events/13564

## Quick start (Podman — preferred)

Cloudflare is happier when container browser traffic egresses through your Mac. Run a tiny host CONNECT proxy, then Podman:

```bash
cp .env.example .env   # set credentials
mkdir -p data
npm run login          # one-time headed login → data/storage-state.json

# Keep proxy alive across reboots (run in your Terminal once)
./scripts/install-host-proxy-launchagent.sh

# Build + start booker in Podman (uses host.containers.internal:8888)
./scripts/run-podman.sh
```

UI: [http://127.0.0.1:8787](http://127.0.0.1:8787)

```bash
podman logs -f court-booker
podman rm -f court-booker   # stop
```

Session cookies live in `data/storage-state.json`. Fallback if Podman still hits CF: `./scripts/run-host.sh`.

## Local run (without container)

```bash
npm install
npx playwright install chromium
cp .env.example .env   # add credentials
npm run book-once      # single pass for today+10 days
npm run dev            # always-on scheduler
```

## Web UI

The always-on service serves a small dashboard on port **8787**:

- **Recurring programs** — master on/off for each auto-book rule
- **Upcoming sessions** — check sessions you want in the booking queue
- **Already booked** — confirmed registrations (from booker results + My Bookings scrape)
- **Refresh from CourtReserve** — login + scrape calendar / bookings (uses your `.env` credentials)

Selections persist in `data/selections.json`. The scheduler only books programs/sessions that are checked.

## Cloudflare / first login

CourtReserve sits behind Cloudflare, which often blocks the container’s headless browser (and can hang on **Continue** if Chrome is started with remote debugging).

Do a one-time **headed** login on your Mac:

```bash
./scripts/chrome-login.sh
# or:  npm run login
```

A normal Chrome window opens. Finish Cloudflare + member login there. The script saves `data/storage-state.json`, recreates the container, then **Check login** in the UI should turn green.

If Cloudflare **Continue** spins forever: close that window, open your everyday Chrome (no special flags), log into CourtReserve once successfully, then re-run `./scripts/chrome-login.sh`.

## How scheduling works

- Target date = **today + `bookingWindowDays`** (default 10) in `timezone`
- Around `windowOpenTime` (default `08:00` club-local), the worker **burst-polls** every `burstIntervalSeconds` for `burstDurationMinutes`
- Outside that window it idles for `idleIntervalMinutes`
- A pass also runs on container start so a reboot can catch up

Adjust open time / timezone in `config/programs.yaml` if your club unlocks at a different clock time.

## Notifications (optional)

Set `NTFY_URL` in `.env` to an [ntfy](https://ntfy.sh) topic URL (e.g. `https://ntfy.sh/my-court-booker`) for success/failure pushes.

## Payment

If registration opens checkout, the booker clicks **Pay** using a **saved payment profile** on your CourtReserve account (`attemptPayment: true`). If that fails, it logs `payment_required` and notifies you so you can finish in the portal.

## Portability

Same `Containerfile` / `compose.yml` works with Podman or Docker Compose elsewhere. Mount `config/` and persist `data/`.

## OpenShift (target runtime)

Intended production home is an **OpenShift** cluster. Skeleton manifests live in [`deploy/openshift/`](deploy/openshift/).

**Current blocker for cluster-only operation:** Cloudflare. Login clearance is IP-sensitive, so a Mac-minted `data/storage-state.json` often fails when the pod egress IP differs. On OpenShift you typically need:

1. Stable **namespace egress IP** (or NAT) used for both session bootstrap and booking
2. One-time login Job/pod on that egress (VNC/noVNC or virtual display) writing into the PVC
3. Deployment + PVC + Secret + Route from `deploy/openshift/`
4. Mac `./scripts/run-host.sh` only as a local fallback until egress + session bootstrap works

See [`deploy/openshift/README.md`](deploy/openshift/README.md) for SCC/Chrome/`oc apply` notes.

## Notes

- Uses member UI automation (Playwright), not the club admin API.
- Keep `.env` private; never commit credentials.
- Automating the portal may conflict with CourtReserve terms — use only for your own account.
