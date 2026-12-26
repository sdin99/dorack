#!/usr/bin/env bash
# Known vulnerabilities in a built image: system packages and node_modules.
#
#   TRIVY_VERSION=0.70.0 scripts/scan-image.sh <image> [linux/arm64]
#
# Without a platform it reads the image for x86-64.
#
# Node.js itself is no package in there, so trivy does not judge it.
# scripts/check-base-versions.mjs does.
set -euo pipefail

image=$1 platform=${2:-linux/amd64}
work=$(mktemp -d)
cd "$work"
case $(uname -m) in aarch64) machine=ARM64 ;; *) machine=64bit ;; esac
file="trivy_${TRIVY_VERSION}_Linux-${machine}.tar.gz"
base="https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}"
curl -fsSL -o "$file" "$base/$file"
curl -fsSL -o sums.txt "$base/trivy_${TRIVY_VERSION}_checksums.txt"
grep "  ${file}$" sums.txt | sha256sum -c -
tar xzf "$file" trivy
cd - > /dev/null

# Everything found is in the log. Only a serious one with a fix fails the run.
"$work/trivy" image --platform "$platform" --scanners vuln --format json --output "$work/found.json" "$image"
node - "$work/found.json" <<'JS'
const { Results = [] } = JSON.parse(require("node:fs").readFileSync(process.argv[2], "utf8"));
// An image that trivy could not read looks just like a clean one.
for (const kind of ["os-pkgs", "lang-pkgs"]) {
  if (!Results.some(r => r.Class === kind)) throw new Error(`trivy read no ${kind}. That is not a pass.`);
}
const found = Results.flatMap(r => (r.Vulnerabilities ?? []).map(v => ({ ...v, Type: r.Type })));
for (const v of found) console.log([v.Severity, v.VulnerabilityID, `${v.PkgName}@${v.InstalledVersion}`, v.FixedVersion ? "fixed in " + v.FixedVersion : "no fix yet"].join("  "));
console.log(`${Results.map(r => r.Type).join(", ")}: ${found.length} known`);
JS
"$work/trivy" image --platform "$platform" --scanners vuln --quiet --ignore-unfixed --severity CRITICAL,HIGH \
  --ignorefile .trivyignore.yaml --exit-code 1 "$image"
