---
title: Notifications
description: How to receive failures and recoveries in Discord, Telegram, Microsoft Teams, ntfy or by email, or pass them to another program with a webhook.
---

Dorack can send a message to Discord, Telegram, Microsoft Teams, ntfy or by email when something fails or
recovers. With a webhook, it can also pass this on to another program such as n8n. Other messengers are not
supported yet.

The Dorack server needs outgoing access to the place that receives the messages: `discord.com` for Discord,
`api.telegram.org` for Telegram, and the address you enter for Microsoft Teams, ntfy and webhooks. For email, it
connects to the SMTP server of the account that sends the mail, on port 587 or 465, or for Microsoft 365 to
`login.microsoftonline.com` and `graph.microsoft.com` over HTTPS. None of them connects to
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

## Connect Microsoft Teams

The **Workflows** app in Teams takes the messages and posts them to a channel or a chat. You need Teams with a
work or school account.

1. In Dorack, open **Settings → Notifications** and select **Microsoft Teams**. If you already have a connection,
   select **Add connection** first.
2. In Teams, open the **Workflows** app and find the template **Send webhook alerts to a channel**. For a chat,
   choose **Send webhook alerts to a chat**.
3. Choose the team and the channel, or the chat, select **Save** and copy the URL. The
   [Microsoft help](https://support.microsoft.com/en-us/office/create-incoming-webhooks-with-workflows-for-microsoft-teams-8ae491c7-0394-4861-ba59-055e33f75498) describes each screen.
4. Paste the URL under **Paste the URL you copied** in Dorack and select **Send test**. Check that the message
   was posted in Teams. The test does not save anything.
5. Choose a name, the message language and the nodes, then select **Connect**.

Templates for “specific people” or “people in an org” need a Microsoft sign-in, so they do not work with Dorack.
The URLs of connectors (`webhook.office.com`), which were retired in May 2026, do not work either.

:::caution[Treat the URL like a password]
Anyone who knows this URL can post to the channel or chat. Dorack stores it encrypted and does not show it again.
If it leaks, delete the workflow in Teams and create a new one.
:::

### When the test succeeds but no message appears

Teams only confirms that it accepted the request. Dorack cannot tell whether the message was posted afterwards.
Open the run history in the Workflows app to find the reason.

### After 45 days without a message

Microsoft [can turn off a workflow](https://learn.microsoft.com/en-us/power-automate/limits-and-config) that has not run for 90 days. To keep the connection
working while nothing fails, Dorack sends one **Connection check** message after 45 days without a message. There
is nothing to do when you receive it.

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

## Connect email

Dorack does not include a mail server, so it needs one email account to send from. You enter this account only
once. Later email connections need only the recipients.

1. Create an app password for the account. The table below shows how for each service.
2. In Dorack, open **Settings → Notifications** and select **Email**. If you already have a connection, select
   **Add connection** first.
3. Enter the email address and the app password. For the services in the table, Dorack sets the server and the
   port by itself.
4. Check the recipients. At first, this is the address that sends. Separate several addresses with commas.
5. Select **Send test** and check that the mail arrived. If it is not in the inbox, check the spam folder. The
   test does not save anything.
6. Choose a name, the message language and the nodes, then select **Connect**.

Failures and recoveries are sent as separate mails. Times are shown in the time zone of the browser you connect
with.

:::caution[An app password is a password]
Anyone who knows it can send mail from the account, and with some services also read its mail. Dorack stores it
encrypted and does not show it again. A separate account for alerts limits the damage if it leaks.
:::

### Get reports by email

Under **What to receive** in an email connection, choose alerts, weekly reports and monthly reports separately. A
connection can also be for reports only. Dorack makes and sends the [reports](/docs/monitoring/#reports) at the time
that you set under **Settings → Monitoring**.

- The mail lists what changed, the usage of each server and the events. It has no IP addresses and no names of
  processes.
- If you choose tags under **Nodes**, the mail covers only nodes with one of those tags. Other nodes that failed along
  with them are only counted. A report without any of these nodes is not sent.
- To send a report that is already there, open it and select **Send by email**.
- If the mail cannot be sent, Dorack tries again at growing intervals for up to one day.

### What each mail service needs

| Service | What to do |
| --- | --- |
| Gmail | Turn on 2-Step Verification and create an [app password](https://support.google.com/accounts/answer/185833). |
| Naver | Turn on SMTP in the mail settings and create an application password under two-step verification. |
| Daum, Kakao Mail | Turn on IMAP/POP3 in the mail settings and create an [app password](https://cs.daum.net/faq/service/43/category/9234/detail/24081) under two-step verification of the Kakao Account. |
| iCloud Mail | Turn on two-factor authentication and create an [app-specific password](https://support.apple.com/en-us/102654). |
| Outlook.com, Hotmail | Cannot send for Dorack, because they do not accept a password over SMTP. They can receive the mail. |
| Microsoft 365 of a company or school | Sends with an app of the organization instead of a password. Follow the steps under [Microsoft 365](#microsoft-365). |

### Microsoft 365

Microsoft is [phasing out passwords](https://techcommunity.microsoft.com/blog/exchange/reminder-smtp-auth-basic-authentication-will-be-disabled-by-default-soon/4583078) for SMTP, so Dorack sends the mail as an app of your organization. You need
an administrator who can register an app in Microsoft Entra and set permissions in Exchange Online.

1. In the [Microsoft Entra admin center](https://entra.microsoft.com/), open **App registrations** and select **New registration** to create
   an app. It needs no redirect URI.
2. Find the application (client) ID and the directory (tenant) ID in the **Overview** of the app.
3. Select **Certificates & secrets → Client secrets → New client secret**. Write down the value of the secret and the
   day it expires. The value is shown only right after you create it. The ID of the secret is not needed.
4. In Dorack, add an email connection and enter the address to send from. Under **Send with**, select
   **Microsoft 365**, then enter both IDs, the client secret and the day it expires.
5. In the Entra admin center, open the same app under **Enterprise apps** and enter its object ID in Dorack. It is not
   the object ID under **App registrations**.
6. Copy the PowerShell commands from Dorack, run them and sign in as an administrator when asked. The first time,
   install the [Exchange Online PowerShell module](https://learn.microsoft.com/en-us/powershell/exchange/exchange-online-powershell-v2) before that.
7. Check that the last command shows `True` under `InScope`, then select **Send test**. It can take 30 minutes to
   2 hours until the permission works. You can save the connection meanwhile and test it later.

The commands let the app send mail from [this one mailbox only](https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac). The app cannot read any mail.

:::caution[Do not add Mail.Send to the API permissions]
If you add `Mail.Send` under **API permissions** in Entra and grant admin consent, this limit no longer works.
Anyone who knows the client secret could then send mail from every account of the organization.
:::

A client secret lasts up to 24 months. From 30 days before the end, Dorack reminds you under the bell and in
**Settings → Notifications**. Create a new secret in the Entra admin center, select **Change secret** and enter the
new value and its last day. As long as the app is the same, the permission stays as it is.

Sent mails stay in the Sent Items folder of the account. Microsoft 365 for the US government and for China is
not supported.

### Other SMTP servers

You can also use the mail server of your company, your own server or a sending service such as Amazon SES. Enter
the email address, and fields for the server, the port and the encryption appear. For the services in the table,
select **Enter the server yourself** to change them.

| Encryption | When to use it |
| --- | --- |
| STARTTLS | Usually on port 587. If the server does not support STARTTLS, Dorack does not send the mail. |
| TLS | Usually on port 465. |
| None | The password and the mail are sent as plain text. Use this only for a server inside your network. |

If the server needs no sign-in, leave the user name and the password empty.

### Change the account that sends

Under **Edit** of an email connection, select **Change** next to the account. The new account applies to every
email connection. If you change the server or the user name, enter the password again. For Microsoft 365, enter
the client secret again if you change the directory or the app. If you change only the address, Dorack shows the
commands that move the permission to the new one. When you delete the last email connection, Dorack deletes the
saved account too.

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

When the signal of an [agent](/docs/agent/) is lost, the message says `pve-01 lost connection`, because the server may
have been switched off on purpose. If it sent a signal while it shut down in the normal way, the message says that
**the host said it was shutting down**. When the signal returns, it says `pve-01 reconnected`. Put the server in
[maintenance mode](/docs/monitoring/#maintenance-mode) before you switch it off, and no message is sent.

A failure that is already under way when you add a connection is not sent to it, unless more nodes fail along
with it later.

## What a message contains

- The name of the node and program that caused the failure, when it started or how long it has lasted, and why
  it failed
- The names of the nodes that failed or recovered along with it
- The titles of up to three runbooks linked to the node that caused it, incident runbooks first

A webhook also gets the ID and the tags of the node that caused it. A mail also contains the name of the
connection.

IP addresses, check targets, original error messages and the contents of runbooks are not sent. If a node
name contains an address or a domain, that name is sent as it is.

## When messages do not arrive

Dorack tries again at growing intervals. After three failed attempts, or at once if a setting has to be
corrected, the reason appears under the bell in **Action required** and in **Settings → Notifications**.
Messages older than 24 hours are not sent.

| Message | What to do |
| --- | --- |
| Discord refused this address. | The webhook was deleted. Dorack does not try again until you save a new address. |
| This is a forum channel. | Add `?thread_id=` and the ID of a post to the address. |
| Telegram refused this token. | The bot was deleted or its token was replaced. Dorack does not try again until you save a new token. |
| The bot may not write there. | Unblock the bot in Telegram or add it to the group again. In a channel, the bot has to be an administrator. |
| Another program uses this bot, so Dorack cannot find the chat. | Create a new bot or enter the chat ID. |
| The workflow was turned off or deleted. | Turn it on again in the Workflows app of Teams, or save the URL of a new one. Once it is on, Dorack continues by itself. |
| Teams refused this URL. | Check that you copied the whole URL. If the template was for “specific people” or “people in an org”, use another template. |
| Dorack may not publish to this topic. | Check the access token on the ntfy server and that its user may write to the topic. |
| A program other than ntfy answers at this address. | Check the address and the port of the server. ntfy under a path is not supported. |
| The other program refused access. | Check the name and the value of the authentication header. |
| Nothing takes requests at this URL. | In n8n, check that the workflow is published, that HTTP Method is POST and that you used the Production URL. |
| This address redirects to another one. | Enter the final address, for example with `https://` instead of `http://`. Dorack does not follow redirects. |
| Too many requests. | Dorack sends the message again shortly. `ntfy.sh` has a [daily limit](https://docs.ntfy.sh/publish/#limitations). |
| The mail server refused the sign-in. | Check that you entered an app password, not the password of the account, and that SMTP or IMAP/POP3 is on in the mail settings. Dorack tries again every 30 minutes, so that the account does not get locked. |
| The mail server refused the sender. | Enter the address of the account that signs in as the email address. |
| This server does not take this kind of encryption. | Select STARTTLS for port 587 and TLS for port 465. |
| The mail server has reached its sending limit. | Dorack sends the mail again within an hour. |
| Check the directory (tenant) ID. Check the application (client) ID. | Enter both IDs again from the **Overview** of the app under **App registrations** in the Entra admin center. Check also that the app was not deleted or turned off. |
| Check the client secret. | Check that you entered the value of the secret, not its ID. If you did not write it down, create a new secret. |
| The client secret has expired. | Create a new one in the Entra admin center and enter it under **Edit → Change** of the email connection. |
| Microsoft refused the sign-in of the app. | Look at the service principal sign-ins in the sign-in logs of the Entra admin center. A Conditional Access policy may have blocked the app. |
| The app may not send mail from this account. | Check that the PowerShell commands under [Microsoft 365](#microsoft-365) were run. If that was just now, wait up to 2 hours. |
| There is no mailbox with this address. | Check that the account has a mailbox, and enter the user name that the Microsoft 365 admin center shows as the email address. |
| Dorack cannot reach Microsoft. | Check DNS and the firewall of the server for outgoing HTTPS to `login.microsoftonline.com` and `graph.microsoft.com`. |
| The certificate of the server is not trusted. | Check whether it has expired. For a private authority, pass its CA certificate to the Dorack container with `NODE_EXTRA_CA_CERTS`. |
| Could not reach Discord. Could not reach Telegram. | Check DNS and the firewall of the server for outgoing HTTPS to `discord.com` or `api.telegram.org`. |
| Could not reach Microsoft Teams. | Check DNS and the firewall of the server for outgoing HTTPS to the server in the workflow URL. |
| Could not reach the ntfy server. Could not reach the Webhook server. | Check the address and the port. The Dorack container has to reach it, so `localhost` does not work. |
| Could not reach the mail server. The mail server did not answer in time. | Check the firewall of the server for outgoing connections on port 587 or 465. Some cloud and internet providers block mail ports. |
| The saved connection cannot be decrypted. | [`DORACK_AUTH_SECRET`](/docs/configuration/#auth) has changed. Enter the URL, the token, the mail password or the client secret again. |
| This version of Dorack does not support this connection. | It was created in a newer version, and Dorack has gone back to an older one. After you update again, Dorack sends the messages that are less than 24 hours old. If you no longer need the connection, delete it. |

When Dorack stops, its messages stop too. Use a monitoring tool that runs elsewhere to watch the server
that Dorack runs on.
