# OpenShift deployment (target)

This app is packaged as a container and intended to run on OpenShift. Local Mac host mode is only a Cloudflare workaround until login + booking share the same egress IP.

## OpenShift notes

- **Non-root:** image already runs as `pwuser` (compatible with restricted SCC).
- **Chrome/Playwright:** needs writable `/tmp` and `/app/data`. Keep `--no-sandbox` (already set). Avoid `readOnlyRootFilesystem: true` unless you mount emptyDirs for browser profile paths.
- **Persistence:** PVC for `/app/data` (session cookies, selections, logs).
- **Secrets:** CourtReserve email/password via Secret → env.
- **UI:** Service + Route on port `8787`.
- **Cloudflare:** `cf_clearance` is IP-sensitive. Mint `storage-state.json` from the **same egress IP** the pod uses (cluster egress / NAT). Options:
  1. One-time login Job with virtual display + VNC/noVNC from that environment
  2. Dedicated egress IP for the namespace so interactive login and the booker match
  3. Temporary Mac host booker until egress + session bootstrap is solved

## Apply (skeleton)

```bash
# Create project/namespace first, then:
oc create secret generic court-booker-creds \
  --from-literal=COURTRESERVE_EMAIL='you@example.com' \
  --from-literal=COURTRESERVE_PASSWORD='secret'

# Edit image name in deployment.yaml, then:
oc apply -f pvc.yaml
oc apply -f deployment.yaml
oc apply -f service.yaml
oc apply -f route.yaml
```

Build/push the image to your cluster registry (or Quay) before deploying:

```bash
podman build -t image-registry.openshift-image-registry.svc:5000/<project>/court-booker:latest -f Containerfile .
podman push image-registry.openshift-image-registry.svc:5000/<project>/court-booker:latest
```

## Config

Mount or bake `config/programs.yaml`. The skeleton mounts an optional ConfigMap at `/app/config`.
