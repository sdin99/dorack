---
title: Node types
description: What each node type is for, its default check method, and how to choose and change a type.
---

The type of a node decides which details it shows and which [check methods](/docs/monitoring/#set-up-a-check) you
can choose.

## Types

### Servers

| Type | Use for | Check methods |
| --- | --- | --- |
| **Physical host** | A server that runs its operating system directly on the hardware | **Agent**, System, TCP, HTTP |
| **Virtual machine** | A virtual machine on a hypervisor | **Agent**, System, TCP, HTTP |
| **Container** | An LXC or Docker container | **Agent**, System, TCP, HTTP |

### Kubernetes

| Type | Use for | Check methods |
| --- | --- | --- |
| **K8s Cluster** | A Kubernetes cluster | **K8S**, TCP, HTTP |
| **K8s Namespace** | A namespace of a cluster | **K8S** |
| **K8s Service** | A fixed address in front of pods | **K8S**, TCP, HTTP |
| **K8s PVC** | Persistent storage that is attached to pods | **K8S** |
| **Database Cluster** | A database that a Kubernetes operator runs | **K8S**, TCP |
| **K8s CronJob** | A job that runs on a schedule | **K8S** |

### Network, storage and external

| Type | Use for | Check methods |
| --- | --- | --- |
| **Router** | The device between your network and the internet | **TCP**, HTTP |
| **Share** | Storage shared over NFS or SMB | **TCP** |
| **External Service** | A service that another company runs and you only use | **HTTP**, TCP, MCP |
| **Hosted App** | An app you deployed yourself, on another company's platform or on your own server | **HTTP**, TCP |

The method in bold is the default. For a **Container** whose parent has an agent that collects Docker containers, the
default is **Container state**.

For a Service, a database cluster, or a CronJob, enter its name and the K8S method checks only that one. For the
other types, it checks the whole namespace you enter.

## Choose a type

### External service or hosted app

If you can fix it yourself when it breaks, it is a **Hosted App**. If you have to wait for the company that runs it,
it is an **External Service**. For example, a function that you deploy to a serverless platform is a hosted app, and
the platform is an external service. Also use a hosted app for an app that runs on your own server without a
container, when you want to see it separately in the topology.

### Node or software

Do not add a node for a database or a web server that is installed on a server. [Register it as
software](/docs/map/#register-software) on the node where it runs. If it runs in a virtual machine or a container
with its own IP address, add that machine or container as a node.

Use a **Database Cluster** only for a database that a Kubernetes operator, such as CloudNativePG, runs as several
instances. See [Database clusters](/docs/adapters/#database-clusters).

An MCP server is software too. To see one separately in the topology, choose **MCP server** when you add a node. See
[MCP servers](/docs/ai-servers/#mcp-servers).

## Change the type

Right-click the node in the topology and select **Configure type…**. Choose a new type, review what changes, and select
**Apply change**.

The parent and the connections stay the same. Software that the new type cannot have is unregistered, and Dorack
lists it before you apply. Programs installed on the server are not affected.
