// Verifies that every accepted node `type` (from api/src/lib/node-types.ts)
// resolves through web/src/lib/icon-map.ts to:
//   1. an IconKind listed in ALL_ICON_KINDS that actually has an SVG glyph in
//      web/src/components/icons/NodeIcon.tsx, and
//   2. a matching colour palette in both themes, and
//   3. a concise uppercase badge label (1..5 chars) in KIND_LABEL,
// and that inventory views share the glyph and honour custom shapes.
//
// Run:
//   node scripts/test-node-icons.mjs
//   node scripts/test-node-icons.mjs --self-test

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function extractStringList(block) {
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function extractRecordEntries(src, constName) {
  const re = new RegExp(`(?:export\\s+)?const\\s+${constName}[^=]*=\\s*\\{([\\s\\S]*?)\\};`);
  const m = src.match(re);
  if (!m) return null;
  const map = new Map();
  for (const row of m[1].matchAll(/([A-Za-z0-9_]+)\s*:\s*"([^"]+)"/g)) {
    map.set(row[1], row[2]);
  }
  return map;
}

function extractNodeIconKeys(nodeIconTsx) {
  const m = nodeIconTsx.match(/const\s+(?:NODE_ICON_PATHS|glyphs)[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!m) return new Set();
  const keys = new Set();
  for (const row of m[1].matchAll(/^\s{2}([a-z0-9_]+)\s*:\s*\(/gm)) {
    keys.add(row[1]);
  }
  return keys;
}

export function checkNodeIcons({
  nodeTypesTs,
  iconMapTs,
  nodeIconTsx,
  nodeIconCss,
  dorackNodeTsx,
  appTsx,
  searchBoxTsx,
  labDetailTsx,
  cardGalleryTsx,
}) {
  const errors = [];

  const ntMatch = nodeTypesTs.match(/NODE_TYPES[^=]*=\s*\[([\s\S]*?)\]/);
  if (!ntMatch) {
    errors.push("api/src/lib/node-types.ts: could not parse NODE_TYPES");
    return errors;
  }
  const nodeTypes = extractStringList(ntMatch[1]);

  const ikMatch = iconMapTs.match(/ALL_ICON_KINDS\s*=\s*\[([\s\S]*?)\]/);
  if (!ikMatch) {
    errors.push("icon-map.ts: could not parse ALL_ICON_KINDS");
    return errors;
  }
  const allIconKinds = new Set(extractStringList(ikMatch[1]));
  const typeToIcon = extractRecordEntries(iconMapTs, "TYPE_TO_ICON");
  const kindLabel = extractRecordEntries(iconMapTs, "KIND_LABEL");
  if (!typeToIcon) errors.push("icon-map.ts: missing exported TYPE_TO_ICON");
  if (!kindLabel) errors.push("icon-map.ts: missing exported KIND_LABEL");
  if (!typeToIcon || !kindLabel) return errors;

  const glyphKeys = extractNodeIconKeys(nodeIconTsx);
  const paletteKeys = new Set();
  for (const [, selector, body] of nodeIconCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const required = ["card-bg", "card-light", "facet-top", "facet-left", "facet-right", "facet-ink"];
    if (required.every((token) => body.includes(`--${token}:`))) {
      for (const [, key] of selector.matchAll(/\[data-palette="(\w+)"\]/g)) paletteKeys.add(key);
    }
  }
  for (const ik of allIconKinds) {
    if (!paletteKeys.has(ik)) {
      errors.push(`NodeIcon.css: incomplete palette for "${ik}"`);
    }
    if (!glyphKeys.has(ik)) {
      errors.push(`NodeIcon.tsx: missing SVG path for IconKind "${ik}"`);
    }
  }

  for (const t of nodeTypes) {
    const mappedIcon = typeToIcon.get(t);
    if (!mappedIcon) {
      errors.push(`icon-map.ts: TYPE_TO_ICON is missing node type "${t}"`);
    } else if (!allIconKinds.has(mappedIcon)) {
      errors.push(`icon-map.ts: TYPE_TO_ICON["${t}"] = "${mappedIcon}" is not in ALL_ICON_KINDS`);
    }

    const label = kindLabel.get(t);
    if (!label) {
      errors.push(`icon-map.ts: KIND_LABEL is missing node type "${t}"`);
    } else if (label.length < 1 || label.length > 5 || label !== label.toUpperCase()) {
      errors.push(`icon-map.ts: KIND_LABEL["${t}"] = "${label}" must be 1..5 uppercase chars`);
    }
  }

  // Keep the map's distinct silhouettes when switching between icon sizes.
  if (typeToIcon.get("k8s_cluster") !== "cluster" || typeToIcon.get("host") !== "host") {
    errors.push("icon-map.ts: clusters and physical hosts must use distinct icons");
  }
  if (typeToIcon.get("vm") !== "vm" || typeToIcon.get("k8s_namespace") !== "ns") {
    errors.push("icon-map.ts: VM and namespace artwork must be mapped independently");
  }
  if (typeToIcon.get("k8s_cronjob") !== "cron") {
    errors.push('icon-map.ts: k8s_cronjob must map to dedicated "cron" icon');
  }
  if (typeToIcon.get("k8s_database") !== "db") {
    errors.push('icon-map.ts: k8s_database must map to dedicated "db" icon');
  }
  if (typeToIcon.get("external_service") !== "ext") {
    errors.push('icon-map.ts: external_service must map to dedicated "ext" icon');
  }
  if (typeToIcon.get("hosted_app") !== "app") {
    errors.push('icon-map.ts: hosted_app must map to dedicated "app" icon');
  }

  // Ensure DorackNode.tsx no longer carries duplicate ICON_KIND / KIND_LABEL tables
  if (/\bconst\s+ICON_KIND\b/.test(dorackNodeTsx) || /\bconst\s+KIND_LABEL\b/.test(dorackNodeTsx)) {
    errors.push("DorackNode.tsx: must import from icon-map.ts rather than defining duplicate ICON_KIND / KIND_LABEL");
  }

  // Icons keep their preview colour. Only the card surface follows the node type.
  if (!nodeIconTsx.includes("iconForNode(props.node)") ||
      !nodeIconTsx.includes('const palette = kind === "mcp" && "node" in props ?') ||
      !nodeIconTsx.includes(": kind;\n") || !nodeIconTsx.includes("data-palette={palette}")) {
    errors.push("NodeIcon.tsx: use the resolved icon colour in all views");
  }
  if (!dorackNodeTsx.includes("const palette = iconForType(kind)") ||
      !dorackNodeTsx.includes("data-palette={palette}") ||
      !/<NodeIcon\b[^>]*kind=\{iconKind\}/.test(dorackNodeTsx)) {
    errors.push("DorackNode.tsx: keep the card's type palette independent of the icon");
  }
  if ((appTsx.match(/<NodeIcon\s+node=\{node\}/g) ?? []).length < 3) {
    errors.push("App.tsx: pass the node in tree branches, leaves and flat rows");
  }
  if (!searchBoxTsx.includes("<NodeIcon node={NODES[hit.id]}")) {
    errors.push("SearchBox.tsx: pass the node in search results");
  }
  if (!["node", "n", "c"].every((key) => labDetailTsx.includes("<NodeIcon node={" + key + "}")) ||
      (labDetailTsx.match(/<NodeIcon\s+node=\{other\}/g) ?? []).length < 2) {
    errors.push("LabDetail.tsx: honour overrides in the header, parent, children and links");
  }
  const preview = labDetailTsx.match(/<NodeIcon\b[^>]*\bkind=\{k\}[^>]*>/)?.[0];
  if (!preview || /\bpalette=/.test(preview)) {
    errors.push("LabDetail.tsx: each picker option must use its own icon family colour");
  }
  if (!cardGalleryTsx.includes("<NodeIcon node={currentNode}") ||
      !cardGalleryTsx.includes("iconForType(id)") || !cardGalleryTsx.includes("<SoftwareIcon")) {
    errors.push("CardGallery.tsx: keep current overrides, type defaults and software logos");
  }

  return errors;
}

const files = {
  nodeTypesTs: readFileSync(resolve(root, "api/src/lib/node-types.ts"), "utf8"),
  iconMapTs: readFileSync(resolve(root, "web/src/lib/icon-map.ts"), "utf8"),
  nodeIconTsx: readFileSync(resolve(root, "web/src/components/icons/NodeIcon.tsx"), "utf8"),
  nodeIconCss: readFileSync(resolve(root, "web/src/components/icons/NodeIcon.css"), "utf8"),
  dorackNodeTsx: readFileSync(resolve(root, "web/src/features/topology-flow/DorackNode.tsx"), "utf8"),
  appTsx: readFileSync(resolve(root, "web/src/App.tsx"), "utf8"),
  searchBoxTsx: readFileSync(resolve(root, "web/src/features/search/SearchBox.tsx"), "utf8"),
  cardGalleryTsx: readFileSync(resolve(root, "web/src/features/lab/CardGallery.tsx"), "utf8"),
  labDetailTsx: readFileSync(resolve(root, "web/src/features/lab/LabDetail.tsx"), "utf8"),
};

if (process.argv.includes("--self-test")) {
  const mutations = [
    {
      name: "missing light theme for a node family",
      input: { ...files, nodeIconCss: files.nodeIconCss.replace("--card-light:", "--missing:") },
    },
    {
      name: "cron no longer shares the service palette",
      input: { ...files, nodeIconCss: files.nodeIconCss.replace('[data-palette="cron"]', '[data-palette="other"]') },
    },
    {
      name: "cluster falls back to host artwork",
      input: { ...files, iconMapTs: files.iconMapTs.replace('k8s_cluster: "cluster"', 'k8s_cluster: "host"') },
    },
    {
      name: "missing namespace artwork",
      input: { ...files, nodeIconTsx: files.nodeIconTsx.replace("  ns: (", "  missing: (") },
    },
    {
      name: "VM falls back to a container",
      input: { ...files, iconMapTs: files.iconMapTs.replace('vm: "vm"', 'vm: "ct"') },
    },
    {
      name: "dropped k8s_cronjob from TYPE_TO_ICON",
      input: { ...files, iconMapTs: files.iconMapTs.replace('k8s_cronjob: "cron",', "") },
    },
    {
      name: "overlong KIND_LABEL badge (>5 chars)",
      input: { ...files, iconMapTs: files.iconMapTs.replace('external_service: "EXT",', 'external_service: "EXTERNAL_SERVICE",') },
    },
    {
      name: "missing cron glyph in NodeIcon.tsx",
      input: { ...files, nodeIconTsx: files.nodeIconTsx.replace("  cron: (", "  cron_missing: (") },
    },
    {
      name: "reintroduced duplicate KIND_LABEL in DorackNode.tsx",
      input: { ...files, dorackNodeTsx: files.dorackNodeTsx + "\nconst KIND_LABEL = {};\n" },
    },
    {
      name: "raw node.kind passed to NodeIcon in App.tsx",
      input: { ...files, appTsx: files.appTsx.replace("<NodeIcon node={node}", "<NodeIcon kind={node.kind}") },
    },
    {
      name: "raw other.kind passed to NodeIcon in LabDetail.tsx",
      input: { ...files, labDetailTsx: files.labDetailTsx.replace("<NodeIcon node={other}", "<NodeIcon kind={other.kind}") },
    },
    {
      name: "card inherits custom glyph colour",
      input: { ...files, dorackNodeTsx: files.dorackNodeTsx.replace("data-palette={palette}", "data-palette={iconKind}") },
    },
    {
      name: "custom icon loses its preview colour",
      input: { ...files, nodeIconTsx: files.nodeIconTsx.replace("data-palette={palette}", "data-palette={cardPalette}") },
    },
    {
      name: "picker forces all previews to the current node colour",
      input: { ...files, labDetailTsx: files.labDetailTsx.replace("kind={k}", "kind={k} palette={typeDefault}") },
    },
    {
      name: "current gallery item ignores user override",
      input: { ...files, cardGalleryTsx: files.cardGalleryTsx.replace("node={currentNode}", "kind={iconForType(id)}") },
    },
    {
      name: "search ignores user override",
      input: { ...files, searchBoxTsx: files.searchBoxTsx.replace("node={NODES[hit.id]}", "kind={NODES[hit.id].kind}") },
    },
  ];

  for (const m of mutations) {
    const errs = checkNodeIcons(m.input);
    if (errs.length === 0) {
      console.error(`FAIL [self-test]: mutation "${m.name}" was not caught`);
      process.exit(1);
    }
    console.log(`  [mutation caught] ${m.name} -> ${errs[0]}`);
  }
  console.log(`ok: all ${mutations.length} deliberate breakage mutations failed as expected`);
}

const realErrors = checkNodeIcons(files);
if (realErrors.length > 0) {
  for (const err of realErrors) console.error(`FAIL: ${err}`);
  process.exit(1);
}
console.log("ok: all node types resolve to shared icons, type palettes and concise KIND_LABEL badges");
