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

## Update

Change `ref` and the image `digest` in the overlay to the new version, and apply it again. Both values are on the page
of Dorack, under **Settings → Notifications → New versions → Check now**. Dorack is away for a few seconds while the new
version starts.

[Back up](/docs/backup/#kubernetes) before you update, or let the overlay do it
[before each update](/docs/backup/#back-up-before-each-update).

## Update pull requests

If the cluster is deployed from a repository on GitHub, for example with Argo CD or Flux, a workflow in that repository
can open a pull request for each new version. Dorack stores the address of the repository for its links. It needs no
token and does not change the repository or the cluster.

1. In Dorack, open **Settings → Notifications** and select **Connect** next to **Deployment repository**.
2. Enter the repository and the folder of the overlay. Leave the folder empty to search the whole repository.
3. Copy the file that is shown and add it to the default branch of the repository as
   `.github/workflows/dorack-update.yml`. Then select **Save** in Dorack.
4. On GitHub, open **Settings → Actions → General** of the repository and turn on **Allow GitHub Actions to create and
   approve pull requests**.

The workflow looks for a new version once a day. To run it right away, open **Actions → Update Dorack** in the
repository and select **Run workflow**.

### What the pull request changes

It changes `ref` and `digest` in the overlay, and nothing else. In the overlay, each of them has to be on a line of its
own, as in [the example above](#3-write-an-overlay). Before it opens the pull request, the workflow checks the signature
of the release, that the image exists, and that the overlay still renders.

When a newer version comes out, the open pull request is updated. If you close it without merging, that version is not
proposed again unless you run the workflow yourself.

### Apply it

Merge the pull request. With automatic sync, Argo CD or Flux applies it within a few minutes. Otherwise, sync it yourself
or run `kubectl apply -k`.

If the new version does not start, the page of Dorack does not open either. Select **Revert** on the merged pull request
and merge the one that this creates. The previous version starts with the database as it is now. If a release cannot go
back this way, its release notes say so, and you [restore the backup](/docs/backup/#kubernetes).

### When no pull request appears

Open the last run of **Update Dorack** under **Actions**. Its summary says what is missing.

| Situation | What to do |
|---|---|
| The workflow has not run for a while | In a public repository, GitHub turns off schedules after 60 days without activity. Turn the workflow on again under **Actions**. |
| Checks on the pull request do not start | They wait for approval, because a workflow created the pull request. Select **Approve workflows to run**. |
| The overlay needs a plugin, such as KSOPS | The workflow cannot render it, and says so in the pull request. Check the change before you merge. |
| The version has no official signature | No pull request is made. Change the two values yourself. |
