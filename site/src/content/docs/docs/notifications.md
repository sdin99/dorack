---
title: Notifications
description: How to receive failures and recoveries in Discord, Telegram or ntfy, or pass them to another program with a webhook.
---

Dorack can send a message to Discord, Telegram or ntfy when something fails or recovers. With a webhook, it
can also pass this on to another program such as n8n. Email and other messengers are not supported yet.

The Dorack server needs outgoing access to the place that receives the messages: `discord.com` for Discord,
`api.telegram.org` for Telegram, and the address you enter for ntfy and webhooks. None of them connects to
Dorack.

## Connect a Discord channel

1. In Dorack, open **Settings → Notifications** and select **Discord**. If you already have a connection,
   select **Add connection** first.
2. In Discord, open **Edit Channel → Integrations → Webhooks** for the channel that should receive the
   alerts. You need the **Manage Webhooks** permission.
3. Create a webhook with **New Webhook** and select **Copy Webhook URL**.
4. Paste the address under **Paste the URL you copied** in Dorack and select **Send test**. Check that the
   message arrived in Discord. The test does not save anything.
5. Choose a name, the message language and the nodes, then select **Connect**.

:::caution[Treat the webhook URL like a password]
Anyone who knows this address can post to the channel. Dorack stores it encrypted and does not show it
again. If it leaks, delete the webhook in Discord and create a new one.
:::

A forum channel needs a post to write to. Add `?thread_id=` and the ID of the post to the address.

## Connect Telegram

In Telegram, a bot sends the messages. It can write to you, to a group or to a channel.

1. In Dorack, open **Settings → Notifications** and select **Telegram**. If you already have a connection,
   select **Add connection** first.
2. In Telegram, open a chat with **BotFather** and send `/newbot`. Choose a name and a username that ends in
   `bot`, and BotFather sends you the bot token.
3. Paste the token under **Paste the bot token** in Dorack and select **Check**.
4. Select **Private chat** or **Group** and open Telegram. You can also scan the QR code with your phone. For a
   private chat, select **Start**. For a group, choose the group to add the bot to. The chat appears in Dorack
   shortly afterwards.
5. Select **Send test** and check that the message arrived. The test does not save anything.
6. Choose a name, the message language and the nodes, then select **Connect**.

:::caution[Treat the bot token like a password]
Anyone who knows the token can control the bot. Dorack stores it encrypted and does not show it again. If it
leaks, send `/token` to BotFather to get a new one and replace it in Dorack under **Edit**.
:::

### Send to a channel

A channel cannot be connected with the link. Add the bot to the channel as an administrator, select **Enter a
chat ID** and enter the `@name` of a public channel or the chat ID. This also works for groups.

### Use one bot for several chats

You can add several connections with the same token. Dorack cannot find the chat of a bot whose messages another
program receives, so create a bot that only Dorack uses.

## Connect ntfy

[ntfy](https://ntfy.sh) is an open source program that sends push notifications to your phone. You can use the
public server `ntfy.sh` without an account, or a server you installed yourself.

1. Install the ntfy app on your phone.
2. In Dorack, open **Settings → Notifications** and select **ntfy**. If you already have a connection, select
   **Add connection** first.
3. Check the server and the topic. Dorack suggests a topic that is hard to guess. If you use your own server,
   change the address of the server.
4. Subscribe to the same server and topic in the ntfy app. On Android, scan the QR code or select **Open in the
   ntfy app** to subscribe right away. On an iPhone, enter them in the app.
5. Select **Send test** and check that the notification arrived. The test does not save anything.
6. Choose a name, the message language and the nodes, then select **Connect**.

Failures are sent with high priority and recoveries with the default priority. Select a notification to open
Dorack, or use its buttons to open a runbook.

:::caution[Treat the topic like a password]
On a server without a sign-in, anyone who knows the topic can read the alerts. `ntfy.sh` is a public server, so
the names of your nodes leave your network. To avoid that, use your own server.
:::

### Servers that need a sign-in

Select **This server needs a sign-in** and enter an access token. You create it on the account page of the ntfy
web app. Its user needs write access to the topic. If you change the server, enter the token again.

### Your own server and iPhones

On an iPhone, notifications from your own server can arrive hours late. To receive them right away, add
`upstream-base-url: "https://ntfy.sh"` to the configuration of the ntfy server. For details, see the
[ntfy documentation](https://docs.ntfy.sh/config/#ios-instant-notifications).

## Connect a webhook

A webhook sends failures and recoveries to another program as JSON. It works with any program that takes HTTP
POST requests, such as n8n, Home Assistant or Node-RED.

1. Create a URL that takes POST requests in the other program. In n8n, add a **Webhook** node, set **HTTP
   Method** to **POST**, publish the workflow and copy the **Production URL**.
2. In Dorack, open **Settings → Notifications** and select **Webhook**. If you already have a connection, select
   **Add connection** first.
3. Paste the URL and select **Send test**. Dorack shows the response code of the other program. The test does not
   save anything.
4. Choose a name, the message language and the nodes, then select **Connect**.

The **Test URL** of n8n works only while the n8n editor is listening. Use the **Production URL** to receive
alerts.

### Authentication header

If the other program needs authentication, select **Add an authentication header** and enter the name and the
value. In n8n, set **Authentication** of the Webhook node to **Header Auth** and use the same name and value. If
you change the server in the URL, enter the value again.

### JSON format

Dorack sends one request for each failure or recovery. Every request has the same fields, including the test.

```json
{
  "event": "outage",
  "id": "3f0c1c7e-6a0e-4a52-9d2a-7c1b5f0e8a11",
  "title": "pve-01 is down",
  "text": "For 1 min · No response in time\nFailed along with it: 2 nodes: media-vm, db-vm",
  "node": { "id": "pve-01", "name": "pve-01", "tags": ["core"], "program": null },
  "reason": { "code": "timeout", "text": "No response in time" },
  "since": "2026-12-25T05:22:00.000Z",
  "recoveredAt": null,
  "others": [{ "name": "media-vm" }, { "name": "db-vm" }],
  "remaining": [],
  "runbooks": [{ "title": "Host does not respond", "url": "https://dorack.example.com/runbooks/host-down" }],
  "url": "https://dorack.example.com/?node=pve-01"
}
```

| Field | Content |
| --- | --- |
| `event` | `outage`, `recovery` or `test` |
| `id` | The ID of the outage. Its recovery has the same value. |
| `title`, `text` | A title and a text in the language you chose. You can pass them on to a messenger as they are. |
| `node` | The node that caused the failure. If a program on it failed, `program` has the name. |
| `reason` | Why it failed. `code` is the same in every language. `null` if the reason is unknown. |
| `since`, `recoveredAt` | When the failure started and ended, in UTC. `recoveredAt` is `null` until then. |
| `others` | The nodes that failed along with it, or in a recovery the nodes that recovered with it. |
| `remaining` | The nodes that are still failing when a recovery is sent. |
| `runbooks` | The runbooks linked to the node that caused it. Empty in a recovery. |
| `url` | The address of the node in Dorack. `null` if **Dorack address** is empty, and so is `url` of the runbooks. |

The other program has to answer with a 2xx status within 10 seconds. Otherwise Dorack sends the request again,
so the same request can arrive twice. Requests with the same `event` and `id` are the same request.

## Choose nodes for a connection

Under **Nodes**, select **By tag** to send only failures of nodes that have one of the chosen tags. A
connection with the tag `media`, for example, receives a message only when a node with that tag fails. The
message always names the cause, even when the cause does not have the tag.

## Add links to messages

Once you have a connection, **Dorack address** appears below the list. Enter the address you use to open
Dorack, and messages link to the node and its runbooks. Leave it empty to send no links. An address that
only works inside your network is fine.

## When a message is sent

[Failures with the same cause](/docs/monitoring/#checks-that-fail-together) are sent as one message. When a
server stops and takes its virtual machines and containers with it, you receive one message about the server.

| Situation | What Dorack does |
| --- | --- |
| A failure starts | Sends a message once it has lasted 1 minute. This leaves time to collect the nodes that fail along with it, and leaves out short interruptions. |
| It recovers within 1 minute | Sends nothing. |
| It recovers | Sends a message with the downtime once it has worked for 1 minute. If other nodes are still failing, Dorack waits up to 3 minutes and then lists them separately. |
| An agent is late | Waits up to 4 minutes so that the cause can be determined. |
| Warning | Sends nothing. |
| Maintenance | Sends nothing, because no new failure is recorded. |
| A check or node is deleted | Sends nothing. |

A failure that is already under way when you add a connection is not sent to it, unless more nodes fail along
with it later.

## What a message contains

- The name of the node and program that caused the failure, when it started or how long it has lasted, and why
  it failed
- The names of the nodes that failed or recovered along with it
- The titles of up to three runbooks linked to the node that caused it, incident runbooks first

A webhook also gets the ID and the tags of the node that caused it.

IP addresses, check targets, original error messages and the contents of runbooks are not sent. If a node
name contains an address or a domain, that name is sent as it is.

## When messages do not arrive

Dorack tries again at growing intervals. After three failed attempts, the reason appears under the bell in
**Action required** and in **Settings → Notifications**. Messages older than 24 hours are not sent.

| Message | What to do |
| --- | --- |
| Discord refused this address. | The webhook was deleted. Dorack does not try again until you save a new address. |
| This is a forum channel. | Add `?thread_id=` and the ID of a post to the address. |
| Telegram refused this token. | The bot was deleted or its token was replaced. Dorack does not try again until you save a new token. |
| The bot may not write there. | Unblock the bot in Telegram or add it to the group again. In a channel, the bot has to be an administrator. |
| Another program uses this bot, so Dorack cannot find the chat. | Create a new bot or enter the chat ID. |
| Dorack may not publish to this topic. | Check the access token on the ntfy server and that its user may write to the topic. |
| A program other than ntfy answers at this address. | Check the address and the port of the server. ntfy under a path is not supported. |
| The other program refused access. | Check the name and the value of the authentication header. |
| Nothing takes requests at this URL. | In n8n, check that the workflow is published, that HTTP Method is POST and that you used the Production URL. |
| This address redirects to another one. | Enter the final address, for example with `https://` instead of `http://`. Dorack does not follow redirects. |
| Too many requests. | Dorack sends the message again shortly. `ntfy.sh` has a [daily limit](https://docs.ntfy.sh/publish/#limitations). |
| The certificate of the server is not trusted. | Check whether it has expired. For a private authority, pass its CA certificate to the Dorack container with `NODE_EXTRA_CA_CERTS`. |
| Could not reach Discord. Could not reach Telegram. | Check DNS and the firewall of the server for outgoing HTTPS to `discord.com` or `api.telegram.org`. |
| Could not reach the ntfy server. Could not reach the Webhook server. | Check the address and the port. The Dorack container has to reach it, so `localhost` does not work. |
| The saved connection cannot be decrypted. | [`DORACK_AUTH_SECRET`](/docs/configuration/#auth) has changed. Enter the URL or the token again. |

When Dorack stops, its messages stop too. Use a monitoring tool that runs elsewhere to watch the server
that Dorack runs on.
