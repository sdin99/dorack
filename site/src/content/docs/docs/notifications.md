---
title: Notifications
description: How to receive failures and recoveries in Discord or Telegram.
---

Dorack can send a message to Discord or Telegram when something fails or recovers. Email and other
messengers are not supported yet.

The Dorack server needs outgoing HTTPS access to `discord.com` for Discord and to `api.telegram.org` for
Telegram. Neither of them connects to Dorack.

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

- The name of the node and program that caused the failure, when it started and why it failed
- The names of the nodes that failed or recovered along with it
- The titles of up to three runbooks linked to the node that caused it, incident runbooks first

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
| Could not reach Discord. Could not reach Telegram. | Check DNS and the firewall of the server for outgoing HTTPS to `discord.com` or `api.telegram.org`. |
| The saved connection cannot be decrypted. | [`DORACK_AUTH_SECRET`](/docs/configuration/#auth) has changed. Enter the webhook URL or the bot token again. |

When Dorack stops, its messages stop too. Use a monitoring tool that runs elsewhere to watch the server
that Dorack runs on.
