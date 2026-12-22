# OpenShift deployment (primary runtime)

Court Booker is intended to run on OpenShift via **OpenShift GitOps (Argo CD)**. Mac `./scripts/run-host.sh` is a Cloudflare fallback only.

Cloudflare `cf_clearance` is IP-sensitive. Mint the session from the **same egress IP** the pod uses via the noVNC Route (Xvfb + headed Chromium), then keep booking/`HEADLESS=true` on that PVC.

## GitOps (recommended)

Same pattern as `subscriber-manager` on this cluster.

### One-time bootstrap

```bash
# 1) Ensure the namespace / secret exist (Secret is NOT in Git)
oc create namespace court-booker --dry-run=client -o yaml | oc apply -f -
oc create secret generic court-booker-creds -n court-booker \
  --from-literal=COURTRESERVE_EMAIL='you@example.com' \
  --from-literal=COURTRESERVE_PASSWORD='secret' \
  --dry-run=client -o yaml | oc apply -f -

# 2) Register the Argo CD Application (lives outside the synced path)
oc apply -f deploy/argocd/application.yaml

# 3) Watch sync
oc get application court-booker -n openshift-gitops -w
```

Argo syncs [`deploy/openshift/`](.) from `main` on https://github.com/pauloleary2000/court-booker.git with automated prune/selfHeal. Deployment image digests are ignored (ImageStream triggers update them).

### After code changes

```bash
git push origin main
# Optional: kick an in-cluster image build
oc start-build court-booker -n court-booker --follow
```

BuildConfig pulls from Git (`Containerfile`). When the ImageStream tag updates, the Deployment rolls out via `image.openshift.io/triggers`.

## Manual apply (without waiting on Argo)

```bash
oc apply -k deploy/openshift
oc start-build court-booker -n court-booker --follow
```

Or `./scripts/oc-deploy.sh` for a local binary build + secret helper.

## Routes

| Route | Port | Purpose |
|-------|------|---------|
| `court-booker` | 8787 | Web UI + API |
| `court-booker-novnc` | 6080 | noVNC desktop for CF / login bootstrap |

```bash
oc get route -n court-booker
```

Treat **noVNC as sensitive**. Lab clusters are fine; on shared/public clusters restrict access.

## Cloudflare / login bootstrap

1. Confirm `ENABLE_NOVNC=true` on the Deployment (default in manifests).
2. Open the `court-booker-novnc` Route (root or `/vnc.html`) and click **Connect**.
3. In another terminal:

```bash
oc exec -it deploy/court-booker -n court-booker -- \
  env HEADLESS=false DISPLAY=:99 node dist/bootstrap-login.js
```

4. In noVNC: clear Cloudflare, log into CourtReserve if needed.
5. Open the UI Route → credential status green → Refresh for My Bookings.

Headless calendar/login may succeed while **My Bookings** still hits Cloudflare. Re-run headed bootstrap from the same pod egress when that happens.

## Cluster notes

- **Non-root:** image runs as `pwuser` (restricted SCC).
- **Chrome/Playwright:** writable `/tmp` + `/app/data` PVC; `--no-sandbox` already set.
- **Persistence:** PVC `court-booker-data` (5Gi) — Argo will not prune/delete it.
- **Config:** ConfigMap `court-booker-config` mounts `programs.yaml` + `profiles.yaml`.
- **Secrets:** never commit `.env`; recreate Secret after wipe from a credential backup.
- **Replicas:** keep at 1 (persistent Chrome profile lock).
