# Dorack licensing and source distribution

Copyright © 2026 the Sorack authors (Dorack).

## Scope

| Component | Terms |
| --- | --- |
| Dorack server, web UI, host agent, remote MCP server and remaining first-party files unless marked otherwise | [GNU Affero General Public License version 3 only](LICENSE) (`AGPL-3.0-only`) |
| Standalone PC adapter, `web/public/dorack-pc.mjs`, also distributed as `/dorack-pc.mjs` | [Apache License 2.0](LICENSES/Apache-2.0.txt) (`Apache-2.0`). The file includes the license text. |
| Third-party dependencies, fonts and artwork | Their respective terms and notices continue to apply. The bundled Pretendard and JetBrains Mono licenses accompany the files under `assets/fonts`. |

The component licenses apply separately. There is no choice of licenses for the
whole product. The experimental MCP and API labs follow the core terms.
Independently developed clients can communicate with Dorack through HTTP or
MCP. Review the applicable terms if you incorporate Dorack code.

This change applies starting with the commit that introduces this file.
Earlier copies distributed under MIT, including releases through v0.1.19,
keep those terms. [The prior MIT notice](LICENSES/MIT.txt) is retained for
the earlier material. It does not license new core changes under MIT.

You may redistribute and modify the core under the terms of AGPL version 3.
The software is provided without warranty to the extent permitted by law.
See LICENSE for the complete terms, including sections 1, 4–6 and 13.

## Getting the source

In official releases, follow **Source code** in the login footer, in Settings
or during AI connection approval. **License** opens the notices and full
license download without requiring sign-in. The source link matches that
build. The container has the same link in `/app/distribution.json`, the
license in `/app/LICENSE` and the other terms in `/app/LICENSES`.
For a GitHub commit, you can also download its source by replacing
`/tree/<commit>` with `/archive/<commit>.tar.gz` in the link.

## Distributing a build or running a modified service

- Keep the copyright, license and warranty notices. Identify changes and
  their dates in modified distributions. Supply the applicable license
  texts, including separate notices for third-party components.
- Offer recipients the corresponding source when distributing images or
  browser bundles. Place exact source download instructions next to the
  build. Make sure the source remains available for as long as required.
- If you modify Dorack and users interact with it remotely, prominently offer
  those users access to the corresponding source of your version at no charge.
  Include users who only interact via API or MCP. Clients may hide server
  metadata, so provide an accessible link in client or onboarding materials too.
- Supply the preferred form for modification, including changes, required
  interface definitions, dependencies and scripts for building, installing
  and running the covered work. Include the API and web sources, SQL
  migrations, manifests, lockfile and build configuration. Keep production
  credentials, private inventory, user runbooks and database contents separate.
- Set the following build argument **only for a public source location**.
  It is visible to the browser and MCP clients. Use a stable link to the
  matching version, without credentials, query parameters or fragments.

```sh
docker build --build-arg DORACK_PUBLIC_SOURCE=https://example.com/releases/dorack/source.tar.gz .
```

Replace the example URL with the actual source before distribution. Local
development builds leave this value empty. They do not advertise a public
source location. For private installations, arrange a source offer accessible
to all relevant users without leaking private addresses to external clients.

## Contributions and branding

By submitting code for inclusion, please confirm you have the rights to
contribute under the applicable component license. Retain third-party
notices and identify any exceptions for review. These guidelines do not
request copyright assignment or permission to relicense contributions for
a separate proprietary edition.

See [brand guidelines](TRADEMARKS.md) for naming and attribution.
