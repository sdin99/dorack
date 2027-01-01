<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../site/src/assets/dorack-dark.svg">
  <img src="../site/src/assets/dorack-light.svg" alt="Dorack" width="190">
</picture>

# Die Topologie deiner Infrastruktur auf einen Blick

Dorack zeigt Status, Verbindungen und Runbooks für Server, VMs, Kubernetes und Apps an einem Ort.<br>
Open Source und selbst gehostet.

[**Installation**](#installation) · [Dokumentation (Englisch)](https://dorack.dev/docs/) · [dorack.dev](https://dorack.dev) · [Releases](https://github.com/sdin99/dorack/releases)

[English](../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · Deutsch

[![Release](https://img.shields.io/github/v/release/sdin99/dorack?label=release&color=155cc5)](https://github.com/sdin99/dorack/releases)
[![Tests](https://github.com/sdin99/dorack/actions/workflows/e2e.yml/badge.svg?branch=main)](https://github.com/sdin99/dorack/actions/workflows/e2e.yml)
[![Lizenz](https://img.shields.io/badge/license-AGPL--3.0-155cc5)](../LICENSE)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/map-en-dark.webp">
  <img src="images/map-en-light.webp" alt="Eine Topologie mit einem Router, drei Hosts, Freigaben, einer virtuellen Maschine und Containern. Rechts stehen die Prüfungen des ausgewählten Hosts und seine Auslastung von CPU, Arbeitsspeicher und Datenträger.">
</picture>

## Was Dorack kann

### Sehen, was wovon abhängt

Füge Hosts, virtuelle Maschinen, Container, Freigaben und Apps zur Topologie hinzu und verbinde sie. Öffne einen Knoten, und
unter **Impact** steht alles, was von seinem Ausfall betroffen ist.

### Ein Ausfall, eine Nachricht

Wenn ein Server andere mitreißt, nennt Dorack die Ursache und führt die übrigen darunter auf. Du bekommst die Nachricht in
Discord, Telegram, Slack, Microsoft Teams, ntfy oder per E-Mail. Mit einem Webhook geht sie an ein anderes Programm.

### Die Lösung steht neben dem Knoten

Schreibe Runbooks in Markdown und verknüpfe sie mit Knoten. Öffnest du einen ausgefallenen Knoten, ist sein Runbook gleich
da. Runbooks lassen sich mit einem Git-Repository synchronisieren, und frühere Versionen bleiben einsehbar.

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/alerts-en-dark.webp">
  <img src="images/alerts-en-light.webp" alt="Eine Meldung: Das NAS ist ausgefallen, und vier weitere Prüfungen sind mit ihm fehlgeschlagen" width="49%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/runbook-en-dark.webp">
  <img src="images/runbook-en-light.webp" alt="Ein Runbook zum Wiederherstellen einer Datenbank, mit Links zu den genannten Knoten" width="49%">
</picture>

</div>

### KI sieht nur die Knoten, die du auswählst

Verbinde Claude oder Codex über MCP. Du legst fest, welche Knoten du wie lange teilst und ob die KI nur lesen oder
auch Runbooks und Knoten ändern darf, mit oder ohne deine Freigabe. Alles ist ausgeschaltet, bis du es einschaltest.

## Was Dorack prüfen kann

| Was | Wie |
| --- | --- |
| **Linux- und Windows-Server** | [dorack-agent](https://dorack.dev/docs/agent/) sendet alle 5 Sekunden die Auslastung von CPU, Arbeitsspeicher, Datenträgern und GPU. Dorack bewahrt [den Verlauf eines Jahres](https://dorack.dev/docs/monitoring/#usage-history) auf. Der Agent öffnet keinen Port und führt keine Befehle von Dorack aus. |
| **Geräte ohne Agent** | TCP- und HTTP-Prüfungen zeigen, ob sie antworten. |
| **Plattformen** | [Kubernetes, Proxmox VE, PostgreSQL, CloudNativePG und node_exporter](https://dorack.dev/docs/adapters/) |
| **KI-Server** | [Ollama, vLLM, llama.cpp, ComfyUI und sieben weitere](https://dorack.dev/docs/ai-servers/), nur anhand ihrer Adresse. Auch MCP-Server lassen sich eintragen. |
| **Geplante Aufgaben** | Eine Zertifikatserneuerung oder ein Datenbank-Dump [meldet sich am Ende](https://dorack.dev/docs/jobs/). Dorack gibt Bescheid, wenn sie fehlschlägt oder die Meldung ausbleibt. |

## Installation

Du brauchst einen Server (x86-64 oder ARM64) mit Docker und Docker Compose v2.

```bash
mkdir -m 700 dorack && cd dorack
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init >> .env
docker compose up -d --wait
```

Öffne <http://localhost:18301> auf dem Server und melde dich als `admin` an. Das Passwort ist der Wert von
`DORACK_ADMIN_PASSWORD` in der Datei `.env`. Um dieselbe Adresse auf deinem eigenen Computer zu öffnen, führe dort zuerst
`ssh -L 18301:localhost:18301 user@server` aus.

Bewahre `.env` sicher zusammen mit deinen Backups auf, denn die Datei enthält auch die
Schlüssel für die Verschlüsselung.

- [Von anderen Computern aus öffnen](https://dorack.dev/docs/compose/#open-from-other-computers)
- [Unter Windows](https://dorack.dev/docs/compose/#install-on-windows) oder [auf Kubernetes installieren](https://dorack.dev/docs/kubernetes/)
- [Sichern und aktualisieren](https://dorack.dev/docs/backup/)
- [Weitere Personen hinzufügen](https://dorack.dev/docs/users/), als Administrator, mit Bearbeitungsrechten oder nur zum Ansehen, und sehen, wer was geändert hat
- [Zwei-Faktor-Authentifizierung einschalten](https://dorack.dev/docs/sign-in/), [Administratorpasswort verloren](https://dorack.dev/docs/troubleshooting/#lost-the-admin-password)

Dorack hat Version 1.0 noch nicht erreicht. Lies vor einem Update die [Versionshinweise](https://github.com/sdin99/dorack/releases). Die App gibt es
auf Englisch und Koreanisch, Japanisch und vereinfachtes Chinesisch sind in der Beta. Die Dokumentation gibt es auf Englisch und Koreanisch. Die Bilder oben zeigen die englische Oberfläche.

## Mitmachen

Stelle Fragen oder zeig, wie du Dorack nutzt, in den [Discussions](https://github.com/sdin99/dorack/discussions). Melde Probleme und
Funktionswünsche in einem [Issue](https://github.com/sdin99/dorack/issues/new/choose). Lass Passwörter, Tokens und Adressen aus deinem
Netzwerk weg. Sicherheitslücken melde bitte [vertraulich](../SECURITY.md) (Englisch).

Wenn du
Dorack bauen oder ändern willst, beginne mit [Developing Dorack](../DEVELOPMENT.md) (Englisch).

Diese deutsche Fassung wurde nicht von Muttersprachlern geprüft. Wenn etwas unnatürlich klingt, sag uns in einem Issue
Bescheid.

## Lizenz

Für den Server, die Web-App und den entfernten MCP-Server gilt ausschließlich die [GNU AGPL, Version 3](../LICENSE). Der
eigenständige [PC-Adapter](../web/public/dorack-pc.mjs) steht unter [Apache 2.0](../LICENSES/Apache-2.0.txt). Lies die
[Lizenzhinweise](../LICENSING.md), bevor du ein Image veröffentlichst oder eine geänderte Version als Dienst anbietest. Für
Name und Logo gelten die [Markenrichtlinien](../TRADEMARKS.md).
