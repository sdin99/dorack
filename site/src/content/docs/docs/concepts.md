---
title: Concepts
description: What nodes, software, connections, checks, and runbooks are.
---

Dorack describes your infrastructure with five things.

| Concept | Meaning | Example |
| --- | --- | --- |
| Node | One thing that you manage | A server, a virtual machine, a namespace, a shared folder |
| Software | A program installed on a node | PostgreSQL, Jellyfin |
| Connection | A relationship between two nodes | A web app that depends on a database |
| Check | A way to find out the status of a node or its software | An open TCP port, an HTTP status code |
| Runbook | A document linked to nodes | Steps to restore a backup, an incident report |

## Nodes

A **node** has one type, such as physical host, virtual machine, container, router, or cluster. The type
decides which fields node details shows. [Node types](/docs/nodes/) has the full list.

A node can have a parent. Place a virtual machine under a physical host, and the topology shows which server it
runs on.

## Software

**Software** is a program that you register on a node. A node can have more than one. For a server with Proxmox
VE, choose physical host as the type and register Proxmox VE as software.

If a program has its own address, or if you want to show its connections to other nodes, you can make it a
separate node instead.

## Connections

A **connection** shows a relationship that a parent cannot: depends on, mounts, routes to, or runs on. See
[Topology and nodes](/docs/map/#connect-nodes).

## Checks

You set up one **check** for the node and one for each program on it. The check of a node shows whether the
server is up, and the check of a program shows whether the program responds. Dorack shows the result as healthy,
warning, or error, and raises an alert on an error. [Monitoring and alerts](/docs/monitoring/) describes the
check methods and statuses.

## Runbooks

A **runbook** is a Markdown document linked to nodes. A node shows its runbooks, and a runbook shows its nodes.
See [Runbooks](/docs/runbooks/).
