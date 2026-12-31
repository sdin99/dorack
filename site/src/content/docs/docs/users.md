---
title: Users and roles
description: Add people with an invite link, choose what each of them may do, and see who changed what.
---

The account from the installation is an administrator. If you use Dorack alone, there is nothing to set up here.

## Roles

| | Administrator | Editor | Viewer |
|---|---|---|---|
| See and export the topology, monitoring, and runbooks | Yes | Yes | Yes |
| Change their own password, two-factor authentication, and devices | Yes | Yes | Yes |
| Edit nodes, connections, runbooks, checks, and scheduled jobs | Yes | Yes | No |
| Connect and update agents, delete nodes for good | Yes | No | No |
| Change settings, API keys, and AI connections | Yes | No | No |
| Manage users and see the activity | Yes | No | No |

An editor can send runbooks to the Git repository that an administrator has connected. Only an administrator can
change a Proxmox check, because it sends the token stored on the server.

:::caution
Every user can see all nodes with their IP addresses and check addresses, and the full text of all runbooks. Do not
write passwords in runbooks, or keys in the address of a check. Passwords, tokens, and webhook addresses that are saved in the settings are not shown to anyone.
:::

## Add a user

1. Open **Settings → Users** and select **Add user**.
2. Enter a username and choose the role. To add an administrator, enter your own password too.
3. Select **Create invite link** and send the link to the person.

The person opens the link, chooses a password, and is signed in. The link works once and expires after 3 days. Dorack
does not show it again. To get a new one, select **Change** next to the user and then **Create link**. The earlier link
stops working.

The link starts with the address in your browser. Open Dorack at an address that the other person can reach before you
create it. A link that starts with `localhost` opens only on your own computer.

## Change a user

Select **Change** next to the user.

| Action | Result |
|---|---|
| Choose another role and select **Save** | It applies at once, also in windows that are open. Someone who is no longer an administrator is signed out everywhere. |
| **Reset password → Create link** | Creates a link to choose a new password. The current password works until then. |
| **Two-factor authentication → Turn off** | For someone who lost the phone and the recovery codes. Ends their sessions. |
| **Signed in on … → Sign out** | Ends their sessions on all devices. |
| **Suspend** | Ends their sessions. They cannot sign in until you select **Turn back on**. |
| **Delete** | Removes the account. Nodes and runbooks stay. |

Dorack asks for your password before it deletes a user, turns off two-factor authentication, or gives someone
administrator rights. You cannot change your own account here, so one administrator always remains.

API keys and AI connections stop when the administrator who made them is suspended, deleted, or gets another role. They
do not come back with the role. Create them again if you still need them.

## See who changed what

**Settings → Users → Activity** lists sign-ins and changes, with the time and the user. A change made by an AI app also
shows the name of its connection. You can filter by user and by kind.

The list shows what was changed, but not the values before and after. Entries are kept for one year.

## When two people edit the same thing

Dorack does not overwrite a change that you have not seen. If someone saved the same node, connection, scheduled job, or
runbook while you were editing, your change is not saved and Dorack tells you. For a runbook, you can compare the two
and choose. For the others, open the window again and repeat your change.
