---
title: Kubernetes
description: Install Dorack on a Kubernetes cluster with the included manifests.
---

You install Dorack from the published image, `ghcr.io/sdin99/dorack`, and the
Kustomize manifests in the repository. Values that differ between clusters, such
as the namespace, image, and storage class, go into an overlay that you write.

## Requirements

- A Kubernetes cluster with x86-64 or ARM64 nodes and a storage class.
- `kubectl` with Kustomize (built in since 1.14).
- For HTTPS, an ingress controller and cert-manager.

## 1. Download the manifests

Replace `<version>` with a [release](https://github.com/sdin99/dorack/releases)
tag.

```bash
git clone --depth 1 --branch <version> https://github.com/sdin99/dorack
cd dorack
```

## 2. Create the Secrets

`dorack-db` holds the database account. `dorack-app` holds the encryption keys
and the admin password.

```bash
kubectl create namespace dorack

kubectl create secret generic dorack-db -n dorack \
  --from-literal=POSTGRES_USERNAME=dorack \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 32)"

kubectl create secret generic dorack-app -n dorack \
  --from-literal=DORACK_AUTH_SECRET="$(openssl rand -base64 48)" \
  --from-literal=DORACK_GIT_TOKEN_KEY="$(openssl rand -base64 32)" \
  --from-literal=DORACK_ADMIN_PASSWORD="$(openssl rand -hex 16)"
```

If you lose the encryption keys, stored tokens and API keys cannot be used
again, so include them in your [backup](/docs/backup/#kubernetes). If you manage
Secrets as files, use the examples in `examples/`.

## 3. Write an overlay

A minimal overlay looks like this. A full annotated template is in
[`deploy/base/README.md`](https://github.com/sdin99/dorack/blob/main/deploy/base/README.md).

```yaml
# kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: dorack
resources:
  # Pin a release tag from https://github.com/sdin99/dorack/releases.
  # A branch ref changes whenever someone pushes to it.
  - github.com/sdin99/dorack//deploy/base?ref=<version>
images:
  # Pin by digest. A tag can be moved to a different image.
  - name: ghcr.io/sdin99/dorack
    digest: sha256:...   # from the GHCR package page for that version
patches:
  - target: { kind: Deployment, name: dorack }
    patch: |
      apiVersion: apps/v1
      kind: Deployment
      metadata: { name: dorack }
      spec:
        template:
          spec:
            containers:
              - name: dorack
                env:
                  - name: POSTGRES_HOST
                    value: dorack-postgres.dorack.svc.cluster.local
                  - name: POSTGRES_DB
                    value: dorack
  - target: { kind: PersistentVolumeClaim, name: dorack-runbooks }
    patch: |
      - op: add
        path: /spec/storageClassName
        value: <your-storage-class>
```

## 4. Apply

In `deploy/postgres/statefulset.yaml`, change `storageClassName` to the storage
class of your cluster. The default is `local-path`. Then apply both:

```bash
kubectl apply -f deploy/postgres/
kubectl apply -k path/to/your/overlay
```

Dorack creates the database tables when it starts.

## 5. Sign in

To try it locally first, use port forwarding:

```bash
kubectl port-forward -n dorack svc/dorack 8080:80
```

Open [http://localhost:8080](http://localhost:8080). The username is `admin`. To
see the password:

```bash
kubectl get secret -n dorack dorack-app -o jsonpath='{.data.DORACK_ADMIN_PASSWORD}' | base64 -d
```

By default, the session is sent over HTTPS only, so some browsers do not keep
you signed in over HTTP. In that case, add `DORACK_COOKIE_SECURE: "false"` to
the `dorack-app` Secret and restart Dorack.

For regular use, [set up HTTPS with an Ingress](/docs/reverse-proxy/#kubernetes).
