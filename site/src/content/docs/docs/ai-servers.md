---
title: AI servers
description: How to register AI programs such as Ollama and vLLM and read their status, version, and loaded models.
---

A server that runs AI models is registered like any other server. Add the server as a [node](/docs/nodes/) and
[register the AI programs](/docs/map/#register-software) that run on it as software.

## See the GPU

The **Overview** of a physical host, virtual machine, or container has the fields **GPU** and **VRAM**. The
[agent](/docs/agent/#gpus) fills them in for NVIDIA and AMD GPUs, and also shows their use, VRAM, temperature, and
power. Without an agent, type them yourself.

A node with a GPU gets a **GPU** mark on its card on the map. A node that only has an integrated AMD GPU does not.
Type something into the **GPU** field if you want the mark there too.

If you do not see the fields, select **View all** next to **spec**.

## Check a program

1. Open the node and select the program in the **Monitoring** tab.
2. Turn on **Enable check**. For **Check method**, choose the one named after the program, such as `Ollama API`.
3. Look at the **Address**. If the node has an IP address, it is filled in with the port that is most often used.
4. Select **Test connection**, then save.

| Program | Suggested port | Reads |
| --- | --- | --- |
| Ollama | 11434 | Version, loaded models |
| Magnitude | 10100 | Version |
| Strata | 8080 | Nothing |
| vLLM | 8000 | Version |
| llama.cpp | 9931 | Version |
| LiteLLM | 4000 | Nothing |
| Open WebUI | 3000 | Version |
| ComfyUI | 8188 | Version |
| Qdrant | 6333 | Version |
| Langfuse | 3000 | Version |
| n8n | 5678 | Nothing |

- The status is checked for all eleven. Change the address if you use another port. Older versions of llama.cpp
  and its Docker examples use 8080.
- For a program below a path of a reverse proxy, include the path, such as `https://ai.example.com/ollama`.
- If llama.cpp has an API key, its version is not read. Its status still is.
- A busy AI server can be slow to answer, so the default for **Consecutive failures** is 3.

Dorack only sends requests that read the status and version. It does not run a model or load one into memory, and
it does not ask for or store an API key.

## Loaded models

When Ollama is checked, the overview shows the models in its memory: name, size, and the part held by the GPU.
Ollama unloads a model that has not been used for a while, so **None** is normal.

The models are not shown while the check fails.

## When it does not connect

If you only need the version, you do not have to allow connections. The
[agent](/docs/agent/#fields-that-fill-themselves) on the same server collects the version of Ollama and Magnitude.

By default, Ollama, Magnitude, Strata, llama.cpp, and ComfyUI only accept connections from their own server. Dorack
may not reach them even on the same server if it is installed as a container.

| Program | Setting that allows other devices |
| --- | --- |
| Ollama | The environment variable `OLLAMA_HOST=0.0.0.0` |
| Magnitude | **Network access** in **Settings → Network** |
| llama.cpp | `--host 0.0.0.0` |
| ComfyUI | `--listen` |
| Strata | Publish the port of the container with `-p 8080:8080` |

:::caution[Check this before you allow connections]
Ollama and ComfyUI have no sign-in by default. Anyone who can reach the address can run models. The `--api-key` of
vLLM protects only some of its paths. Allow only Dorack and the devices that need it in the firewall, and do not
open the port to the internet.
:::

| Result of the test | What to check |
| --- | --- |
| Connection refused | Whether the program runs, and whether it accepts connections as described above. |
| Another program answers there | Whether the address and port belong to the program. A proxy that shows a sign-in page in front of it also gives this result. |
| HTTP 401, HTTP 403 | A proxy or the program wants a key even for the status. With **TCP** as the check method you can check whether the port responds. |
| HTTP 503 | The program is starting or loading a model. |
