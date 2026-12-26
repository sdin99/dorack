---
title: Integrations
description: How to read status from Proxmox VE, node_exporter, Kubernetes, and PostgreSQL.
---

TCP and HTTP checks work without any setup. This page covers the checks that need credentials or something
installed. For Linux servers with systemd and for Windows servers, we recommend the [agent](/docs/agent/).

| Check method | Reads | Needs |
| --- | --- | --- |
| [PROXMOX](#proxmox-ve) | Proxmox VE version, number of VMs and containers | An API token |
| [System](#node_exporter) | CPU, memory, and disk usage, uptime | node_exporter |
| [K8S](#kubernetes) | State of the workloads and [database clusters](#database-clusters) in a namespace | Dorack installed in the cluster |
| [PostgreSQL](#postgresql) | Version, database size, number of connections | A read-only account |

Credentials are set with environment variables. With Docker Compose, add them to `.env` and apply them with
`docker compose up -d`. On Kubernetes, add them to the `dorack-app` Secret and restart the pod.

## Proxmox VE

1. In Proxmox, open **Datacenter → Permissions**, create the user `dorack@pve`, and give it the `PVEAuditor`
   role on `/`.
2. Under **API Tokens**, create a token for that user. Keep **Privilege Separation** on, and give the token the
   `PVEAuditor` role on `/` too.
3. Set the environment variables of Dorack.

   ```bash
   DORACK_PROXMOX_USER=dorack@pve!dorack
   DORACK_PROXMOX_TOKEN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
   DORACK_PROXMOX_INSECURE=true   # only if Proxmox uses a self-signed certificate
   ```

4. Register the software **Proxmox VE** on the node of the Proxmox server.
5. Open Proxmox VE in the **Monitoring** tab and choose **PROXMOX** as the check method.
6. In **PVE node name**, enter the server name shown in the list on the left side of Proxmox. If the node has an
   IP address, leave **Host** empty.

:::danger[Do not use a `root@pam` token]
A token with Privilege Separation off has every permission of its user. If a `root@pam` token leaks, it gives
control of the whole cluster. Dorack only reads, so the `PVEAuditor` role is enough.
:::

## node_exporter

Install [node_exporter](https://github.com/prometheus/node_exporter) on the server and let Dorack reach port
9100. Then choose **System** as the check method of the node. If the port is empty, Dorack uses 9100.

Every disk is collected, by the same rules as with [the agent](/docs/agent/#disks).

node_exporter answers without a sign-in, so open port 9100 to your internal network only.

## Kubernetes

[Dorack installed in a cluster](/docs/kubernetes/) can check the namespaces of that cluster. The install
manifests include the read permissions it needs, so there is nothing to set. They do not include permission to
read Secrets.

1. Create a node of the type **Namespace**.
2. In the **Monitoring** tab, choose **K8S** as the check method and enter the name of the namespace. If you
   leave it empty, Dorack uses the node name.

| Status | Condition |
| --- | --- |
| Healthy | All Deployments, StatefulSets, and pods are ready. |
| Warning | Some workloads are not ready. |
| Unknown status | The namespace is empty or cannot be read. |

To check a single Service or CronJob, create its node and enter the namespace and its name in the **Monitoring** tab.

Dorack installed outside the cluster cannot use this method. Check the address of the service with HTTP or TCP
instead.

### Database clusters

See the instances, version, and backups of a database that a Kubernetes operator runs, without a database account.
Dorack currently supports the PostgreSQL clusters of [CloudNativePG](https://cloudnative-pg.io/).

1. Add the namespace of the database as a node and check it with K8S.
2. Open the add node window from that namespace and choose **Database Cluster**.
3. Choose one of the clusters found. Its check is set up at the same time.

| Status | Condition |
| --- | --- |
| Healthy | All instances are ready and nothing is in progress. |
| Warning | Only some instances are ready, a failover or an upgrade is in progress, or a configured backup failed. |
| Error | No instance is ready, or the cluster was deleted. |
| Unknown status | The cluster is hibernated, or Dorack has no permission to read it. |

The backup fields appear only for a cluster whose backups are set up in CloudNativePG. If you back it up another way,
such as a CronJob that runs `pg_dump`, add that CronJob as a node and connect it to the database cluster.

If you see "No permission to read database clusters", the manifests of an earlier version are still applied. Change
the `ref` in your [overlay](/docs/kubernetes/) to the new version and apply it again.

## PostgreSQL

A TCP check only shows that the port responds. Use this method to also check that sign-in works and to read the
size of the database.

1. Create an account for Dorack in the database. It only needs permission to connect.

   ```sql
   CREATE ROLE dorack LOGIN PASSWORD 'new password';
   GRANT CONNECT ON DATABASE app TO dorack;
   ```

2. In Dorack, open the node of the database server and find **Node ID** under **Overview**.
3. Set the target in an environment variable, on one line. For more databases, add more entries to the list.

   ```bash
   DORACK_PG_TARGETS='[{"nodeId":"db-01","host":"192.0.2.21","port":5432,"database":"app","username":"dorack","password":"new password"}]'
   ```

4. Register the software **PostgreSQL** on the node and choose **PostgreSQL** as the check method.

Dorack connects with TLS and verifies the certificate of the server. If the database does not support TLS, add
`"tls": false` to the entry. The password and the results are then not encrypted, so use this only on a network
you trust.

Add only one entry per node. If any entry is not valid, Dorack does not use the list at all.
