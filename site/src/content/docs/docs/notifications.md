---
title: Notifications
description: How to receive messages about nodes, scheduled jobs and disks in Discord, Telegram, Slack, Microsoft Teams, ntfy, by email or with a webhook, and how to find out when Dorack itself stops.
---

Dorack can send a message to Discord, Telegram, Slack, Microsoft Teams, ntfy or by email when a node fails, a
[scheduled job](/docs/jobs/) fails or does not run, or a disk is running out of space. With a webhook, it can also pass
this on to another program such as n8n. Other messengers are not supported yet.

When Dorack itself stops, it cannot send anything. To hear about that as well, let it
[send a signal to a service outside](#when-dorack-itself-stops).

The Dorack server needs outgoing access to the place that receives the messages: `discord.com` for Discord,
`api.telegram.org` for Telegram, `hooks.slack.com` for Slack, and the address you enter for Microsoft Teams, ntfy and webhooks. For email, it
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

## Connect a Slack channel

Slack takes the messages through an app that you create in your workspace. The app needs no server and no
listing in the Slack Marketplace.

1. In Dorack, open **Settings → Notifications** and select **Slack**. If you already have a connection, select
   **Add connection** first.
2. Select **Create a Slack app**. Slack opens the form for a new app with its name and description filled in. Choose
   your workspace and create the app.
3. In the settings of the app, open **Incoming Webhooks** and turn on **Activate Incoming Webhooks**.
4. Select **Add New Webhook to Workspace**, choose the channel and select **Authorize**. For a private channel, you
   have to be a member of it.
5. Copy the webhook URL, paste it under **Paste the URL you copied** in Dorack and select **Send test**. Check that the
   message arrived in Slack. The test does not save anything.
6. Choose a name, the message language and the nodes, then select **Connect**.

If the form opens empty, choose **From scratch** and enter a name yourself. The
[Slack documentation](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/) describes each step.

In some workspaces, an admin has to approve the app first. The free plan allows
[10 apps](https://slack.com/help/articles/27204752526611-Feature-limitations-on-the-free-version-of-Slack) in a workspace, including
the ones you create yourself.

:::caution[Treat the webhook URL like a password]
Anyone who knows this URL can post to the channel. Dorack stores it encrypted and does not show it again. If it leaks,
remove the webhook in the settings of the app and add a new one. Slack also revokes URLs that it finds in public places.
:::

### Send to several channels

Each URL belongs to one channel. For another channel, add a webhook to the same app and add another connection in Dorack.

### Change the name and the picture

The messages appear under the name of the app. Change its name and add a picture under **Basic Information → Display
Information** in the settings of the app.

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

Under [What to receive](#choose-what-to-receive) in an email connection, choose weekly and monthly reports. A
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

A webhook sends the messages to another program as JSON. It works with any program that takes HTTP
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

Dorack sends one request for each message. Every request has the same fields, including the test.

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
  "disks": [],
  "url": "https://dorack.example.com/?node=pve-01"
}
```

| Field | Content |
| --- | --- |
| `event` | `outage`, `recovery`, `disk_low` (a disk is running out of space), `disk_recovered` (it has room again), `job_failed`, `job_missed` (a job was not completed in time), `job_recovered` (it was completed again) or `test` |
| `id` | The ID of the message. A recovery has the same value as its outage, `disk_recovered` the same as its `disk_low`, and `job_recovered` the same as the message about the job before it. |
| `title`, `text` | A title and a text in the language you chose. You can pass them on to a messenger as they are. |
| `node` | The node that caused the failure, or the one with the disk or the job. If a program on it failed, `program` has the name. |
| `reason` | Why it failed. `code` is the same in every language. For a job that sent an exit code, `code` is `exit`. `null` if the reason is unknown, for disks and for `job_missed`. |
| `since`, `recoveredAt` | When the failure, the lack of space or the trouble with a job started and ended, in UTC. `recoveredAt` is `null` until then. |
| `others` | The nodes that failed along with it, or in a recovery the nodes that recovered with it. |
| `remaining` | The nodes that are still failing when a recovery is sent. |
| `runbooks` | The runbooks linked to the node that caused it. Empty in a recovery. |
| `disks` | The disks that a message about disks is about. Empty in the others. |
| `job` | Only in messages about scheduled jobs |
| `url` | The address of the node in Dorack. For a job, the address of the job. For disks, the address of the server on the monitoring page. `null` if **Dorack address** is empty, and so is `url` of the runbooks. |

Each entry of `disks` looks like this:

```json
{ "path": "/srv/photo", "system": false, "usedPercent": 96.1, "freeGb": 160, "fullAt": "2027-01-10T18:00:00.000Z" }
```

`fullAt` is an **estimate** of when the disk will be full, or `null` if there is none. `system` is `true` for the system disk.
`path` is `null` if the agent reports only one disk, and `freeGb` is `null` if the size of the disk is unknown.

`job` looks like this. `problem` is `failed` or `missed`, and `exitCode` is `null` if the job sent none.

```json
{ "id": "8d1f…", "name": "Database dump", "problem": "failed", "exitCode": 1, "dueAt": "2026-12-29T17:00:00.000Z", "graceMinutes": 60 }
```

The other program has to answer with a 2xx status within 10 seconds. Otherwise Dorack sends the request again,
so the same request can arrive twice. Requests with the same `event` and `id` are the same request. The
exception is `disk_recovered`: disks that were reported together can have room again one after the other, so compare the
`path` in `disks` as well.

## Choose what to receive

Under **What to receive**, choose what each connection is for. The list of connections shows what each of them
receives.

| Item | Content |
| --- | --- |
| Node status | Failures and recoveries of nodes |
| Scheduled jobs | [Jobs that fail or are not completed in time](/docs/jobs/#alerts), and jobs that are completed again |
| Disk space | [Disks that are running out of space](#when-a-message-about-disks-is-sent), and disks that have room again |
| Weekly report, monthly report | Only for email connections |

A new connection starts with node status, scheduled jobs and disk space selected. When you update to version 0.20,
scheduled jobs are added to the connections that receive the node status. A connection that you created in version 0.17
or earlier gets no messages about disks until you select **Disk space** under **Edit**.

## Choose nodes for a connection

Under **Nodes**, select **By tag** to send only messages about nodes that have one of the chosen tags. A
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

### When a message about disks is sent

The limits are those of [Needs a look](/docs/monitoring/#the-monitoring-page) on the monitoring page: a disk at 95% or
more, or at 90% or more if less than 100 GB is left or it is estimated to be full within 90 days.

| Situation | What Dorack does |
| --- | --- |
| A disk passes the limit | Sends `nas is low on disk space` once it has lasted 10 minutes. Disks of the same server that pass it together are sent as one message. |
| It has room again | Sends `nas has disk space again` once it has been below 88% for 10 minutes. For a large disk, below 93% is enough if more than 110 GB is left and it is not estimated to be full within 90 days. |
| It moves up and down around the limit | Sends nothing more until it has room again. |
| The server is disconnected or in maintenance | Sends nothing. Dorack decides once data arrives again or the maintenance is over. |

The date on which a disk will be full is an **estimate** from its history. It takes more than a week of records. When
you select disk space for a connection, it also receives one message about disks that are already past the limit.

## What a message contains

- The name of the node and program that caused the failure, when it started or how long it has lasted, and why
  it failed
- The names of the nodes that failed or recovered along with it
- The titles of up to three runbooks linked to the node that caused it, incident runbooks first

A message about a scheduled job has the name of its node and of the job, when it was due or failed, and the exit code.

A message about disks has the name of the server and, for each disk, its path, how full it is, how much is left and
the date on which it is estimated to be full.

A webhook also gets the ID and the tags of the node. A mail also contains the name of the connection.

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
| The webhook was deleted or can no longer be used. | Add a new webhook in the settings of the Slack app. Dorack does not try again until you save the new URL. |
| The channel is archived. | Unarchive the channel in Slack, and Dorack continues by itself. Or save the URL of another channel. |
| The workspace restricts posting to this channel. | Ask an admin of the Slack workspace whether apps may post there. Some workspaces restrict `#general`. |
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
| Could not reach Discord. Could not reach Telegram. Could not reach Slack. | Check DNS and the firewall of the server for outgoing HTTPS to `discord.com`, `api.telegram.org` or `hooks.slack.com`. |
| Could not reach Microsoft Teams. | Check DNS and the firewall of the server for outgoing HTTPS to the server in the workflow URL. |
| Could not reach the ntfy server. Could not reach the Webhook server. | Check the address and the port. The Dorack container has to reach it, so `localhost` does not work. |
| Could not reach the mail server. The mail server did not answer in time. | Check the firewall of the server for outgoing connections on port 587 or 465. Some cloud and internet providers block mail ports. |
| The saved connection cannot be decrypted. | [`DORACK_AUTH_SECRET`](/docs/configuration/#auth) has changed. Enter the URL, the token, the mail password or the client secret again. |
| This version of Dorack does not support this connection. | It was created in a newer version, and Dorack has gone back to an older one. After you update again, Dorack sends the messages that are less than 24 hours old. If you no longer need the connection, delete it. |

## When Dorack itself stops

When Dorack or the server it runs on stops, it cannot send a message. Instead, Dorack sends a signal to a service
outside every minute, and that service tells you when the signal stops. It works with
[Healthchecks](https://healthchecks.io/) and [Uptime Kuma](https://github.com/louislam/uptime-kuma).

The service has to run on a different server than Dorack. On the same server, both would stop together.

### Healthchecks

1. Add a check in Healthchecks and set **Period** to 1 minute and **Grace Time** to 3 minutes.
2. Set up there how you want to be told, for example by email or in a messenger.
3. Copy the **Ping URL** of the check. It starts with `https://hc-ping.com/`, or with the address of your own
   Healthchecks server.
4. Paste it in Dorack under **Settings → Notifications → When Dorack itself stops** and select **Connect**. Dorack
   sends one signal to check the address and then saves it.

### Uptime Kuma

1. Select **Add New Monitor** and choose **Push** as the **Monitor Type**.
2. Change **Heartbeat Interval** to 180 seconds. With the default of 60 seconds, a signal that is only slightly late
   can already count as down.
3. Choose where to send the notification, save the monitor and copy the **Push URL**.
4. Paste it in Dorack under **Settings → Notifications → When Dorack itself stops** and select **Connect**.

### When the signal is sent

Dorack sends the signal only while it can write to its database and its checks and alerts are running. So the signal
also stops when the program is up but no longer does its work. The signal contains no names or states of nodes.

Anyone who knows the address can send the signal in place of Dorack. Dorack stores it encrypted and does not show it
again. If the signal cannot be sent, the reason appears under **When Dorack itself stops**. While you update or
restart Dorack, the signal pauses. If that takes longer than the 3 minutes above, the service may send a message.

## New versions

Turn on **New versions** under **Settings → Notifications** to look for a new version on GitHub once a day. When there
is one, a dot appears on the bell, and you can open how to update under **News** in the notifications. It is not sent to
messengers or by email. With **Check now** you can look once without turning it on.

It is off at first. To look for a new version, Dorack requests the public list of releases from `api.github.com`. It does
not send your version or anything about your installation. On Kubernetes, it also gets the `compose.yaml` of that release
from `github.com`, which contains the digest of the image.

No update starts by itself. Follow the steps under [Update](/docs/backup/#update), or select the button in the window
of the new version if you [allowed that for the agent](/docs/agent/#update-dorack-from-its-page). On Kubernetes, your
repository can open an [update pull request](/docs/kubernetes/#update-pull-requests). An image that you built yourself has
no version number, so this is not available there.
