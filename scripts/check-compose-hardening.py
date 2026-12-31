#!/usr/bin/env python3
"""Assert that both Compose files and .env.example preserve security hardening.

compose.yaml is what people install. compose.test.yaml builds from source.
Mirrors scripts/check-deploy-hardening.py so regressions (0.0.0.0 port exposure, exposed database port, root
user, missing capability drop, mutable image tags, or hardcoded fallback
secrets) fail fast in automated checks.

Usage:
  python3 scripts/check-compose-hardening.py
  python3 scripts/check-compose-hardening.py --self-test
"""
from __future__ import annotations

import copy
import pathlib
import re
import sys

try:
    import yaml
except ImportError:
    sys.exit("PyYAML required: pip install pyyaml")

ROOT = pathlib.Path(__file__).resolve().parent.parent
COMPOSE_PATH = ROOT / "compose.test.yaml"
INSTALL_PATH = ROOT / "compose.yaml"
ENV_EXAMPLE_PATH = ROOT / ".env.example"
GITIGNORE_PATH = ROOT / ".gitignore"
DOCKERIGNORE_PATH = ROOT / ".dockerignore"

DIGEST_RE = re.compile(r"^[^@\s]+@sha256:[0-9a-f]{64}$")
NUMERIC_USER_RE = re.compile(r"^(\d+):(\d+)$")
LOOPBACK_PORT_RE = re.compile(
    r"^127\.0\.0\.1:(?:\$\{[A-Z0-9_]+:-(\d+)\}|(\d+)):(\d+)$"
)
REQUIRED_SECRET_RE = re.compile(r"^\$\{[A-Z0-9_]+:\?[^}]+\}$")
INSTALL_PORT = "${DORACK_BIND_ADDRESS:-127.0.0.1}:${DORACK_BIND_PORT:-18301}:3001"
INSTALL_IMAGE_RE = re.compile(r"^\$\{DORACK_IMAGE:\?[^}]+\}$")
DISALLOWED_DEFAULT_PORTS = {80, 443, 3000, 3001, 5173, 5432, 8080}


def validate_restart(where: str, svc: dict) -> list[str]:
    if svc.get("restart") not in ("unless-stopped", "always"):
        return [f"{where}: restart must be 'unless-stopped' or 'always' to survive reboots"]
    return []


def validate_service(where: str, svc: dict) -> list[str]:
    errs: list[str] = []
    for forbidden in ("privileged", "network_mode", "pid", "ipc"):
        if svc.get(forbidden):
            errs.append(f"{where}: {forbidden} must not be set")

    user_val = str(svc.get("user") or "")
    m_user = NUMERIC_USER_RE.match(user_val)
    if not m_user:
        errs.append(f"{where}: user must be explicit numeric 'uid:gid' (got {user_val!r})")
    elif int(m_user.group(1)) == 0 or int(m_user.group(2)) == 0:
        errs.append(f"{where}: user/group must be non-root (got {user_val!r})")

    if svc.get("read_only") is not True:
        errs.append(f"{where}: read_only must be true")

    cap_drop = svc.get("cap_drop") or []
    if "ALL" not in cap_drop:
        errs.append(f"{where}: cap_drop must include 'ALL'")

    sec_opt = svc.get("security_opt") or []
    if "no-new-privileges:true" not in sec_opt:
        errs.append(f"{where}: security_opt must include 'no-new-privileges:true'")
    return errs


def validate_database(services: dict, networks: dict) -> list[str]:
    errs: list[str] = []
    pg = services.get("postgres")
    if isinstance(pg, dict):
        if pg.get("ports"):
            errs.append("services.postgres: must not publish host ports (0 external DB ports)")
        pg_nets = pg.get("networks") or []
        if not pg_nets:
            errs.append("services.postgres: must attach to an internal network")
        for net_name in pg_nets:
            net_cfg = networks.get(net_name) or {}
            if net_cfg.get("internal") is not True:
                errs.append(
                    f"services.postgres: network {net_name!r} must set 'internal: true'"
                )
    return errs


def validate_install_dict(doc: dict) -> list[str]:
    """compose.yaml: the same isolation, with settings from the user's .env."""
    services = doc.get("services") if isinstance(doc, dict) else None
    if not isinstance(services, dict) or set(services) != {"dorack", "postgres", "init"}:
        return ["compose.yaml: services must be dorack, postgres and init"]
    errs: list[str] = []
    app, pg, init = services["dorack"], services["postgres"], services["init"]

    for name, svc in services.items():
        where = f"services.{name}"
        # `init` runs once and needs no network. The others restart.
        if name == "init":
            svc = {k: v for k, v in svc.items() if k != "network_mode"}
        else:
            errs.extend(validate_restart(where, svc))
        errs.extend(validate_service(where, svc))
    errs.extend(validate_database(services, doc.get("networks") or {}))

    if init.get("network_mode") != "none" or init.get("profiles") != ["init"]:
        errs.append("services.init: must stay out of `up` and have no network")
    if init.get("volumes") or init.get("ports") or init.get("env_file"):
        errs.append("services.init: must not reach data, ports or the settings file")
    for name, svc in (("dorack", app), ("init", init)):
        if not INSTALL_IMAGE_RE.match(str(svc.get("image") or "")):
            errs.append(f"services.{name}: the release workflow fills in ${{DORACK_IMAGE:?...}}")
    if not DIGEST_RE.match(str(pg.get("image") or "")):
        errs.append("services.postgres: image must pin an immutable @sha256:<64hex> digest")
    if app.get("ports") != [INSTALL_PORT]:
        errs.append(f"services.dorack: ports must be {INSTALL_PORT!r}, this computer by default")
    if app.get("env_file") != "${DORACK_ENV_FILE:-.env}":
        errs.append("services.dorack: must read its settings from .env, or from the file DORACK_ENV_FILE names")
    if pg.get("env_file"):
        errs.append("services.postgres: must not receive the secrets of Dorack")
    for name, svc in (("postgres", pg), ("init", init)):
        if (svc.get("environment") or {}).get("POSTGRES_PASSWORD") != "${POSTGRES_PASSWORD:-}":
            errs.append(f"services.{name}: POSTGRES_PASSWORD must come from .env, with no fallback value")
    for key in app.get("environment") or {}:
        if re.search(r"SECRET|PASSWORD|TOKEN|KEY", key):
            errs.append(f"services.dorack: {key} belongs in .env, not in the file people download")
    return errs


def validate_compose_dict(doc: dict) -> list[str]:
    errs: list[str] = []
    if not isinstance(doc, dict):
        return ["compose document must be a YAML mapping"]

    services = doc.get("services")
    if not isinstance(services, dict) or not services:
        return ["services mapping is missing or empty"]

    for expected in ("postgres", "dorack"):
        if expected not in services:
            errs.append(f"missing required service {expected!r}")

    networks = doc.get("networks") or {}

    for name, svc in services.items():
        where = f"services.{name}"
        if not isinstance(svc, dict):
            errs.append(f"{where}: must be a mapping")
            continue

        errs.extend(validate_restart(where, svc))
        errs.extend(validate_service(where, svc))

        if "image" in svc:
            img = str(svc["image"])
            if not DIGEST_RE.match(img):
                errs.append(f"{where}: image {img!r} must pin an immutable @sha256:<64hex> digest")

    errs.extend(validate_database(services, networks))
    pg = services.get("postgres")
    if isinstance(pg, dict):
        pg_env = pg.get("environment") or {}
        pw_expr = str(pg_env.get("POSTGRES_PASSWORD") or "")
        if not REQUIRED_SECRET_RE.match(pw_expr):
            errs.append(
                "services.postgres: POSTGRES_PASSWORD must require .env via '${POSTGRES_PASSWORD:?...}'"
            )

    app = services.get("dorack")
    if isinstance(app, dict):
        if "image" in app and "sdin99/" in str(app["image"]):
            errs.append("services.dorack: local build must not carry a mutable sdin99/* tag")
        ports = app.get("ports") or []
        if not ports:
            errs.append("services.dorack: must declare a 127.0.0.1 loopback port mapping")
        for p in ports:
            p_str = str(p)
            m_port = LOOPBACK_PORT_RE.match(p_str)
            if not m_port:
                errs.append(
                    f"services.dorack: port {p_str!r} must bind strictly to 127.0.0.1:<port>:3001"
                )
            else:
                host_port = int(m_port.group(1) or m_port.group(2))
                if host_port in DISALLOWED_DEFAULT_PORTS:
                    errs.append(
                        f"services.dorack: default host port {host_port} must not use common default ports"
                    )

        app_env = app.get("environment") or {}
        for secret_key in ("POSTGRES_PASSWORD", "DORACK_AUTH_SECRET", "DORACK_ADMIN_PASSWORD"):
            expr = str(app_env.get(secret_key) or "")
            if not REQUIRED_SECRET_RE.match(expr):
                errs.append(
                    f"services.dorack: {secret_key} must require .env via '${{{secret_key}:?...}}'"
                )

        health_expr = str(app_env.get("DORACK_HEALTH_ENABLED") or "")
        if ":-false}" not in health_expr and health_expr != "false":
            errs.append(
                "services.dorack: DORACK_HEALTH_ENABLED must default to false for synthetic test isolation"
            )

    return errs


def validate_repo_files() -> list[str]:
    errs: list[str] = []
    if not COMPOSE_PATH.is_file():
        return [f"missing {COMPOSE_PATH.name}"]
    doc = yaml.safe_load(COMPOSE_PATH.read_text(encoding="utf-8"))
    errs.extend(validate_compose_dict(doc))
    errs.extend(validate_install_dict(yaml.safe_load(INSTALL_PATH.read_text(encoding="utf-8"))))

    if not ENV_EXAMPLE_PATH.is_file():
        errs.append("missing .env.example")
    else:
        raw_env = ENV_EXAMPLE_PATH.read_text(encoding="utf-8")
        kv: dict[str, str] = {}
        for line in raw_env.splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            kv[k.strip()] = v.strip()
        for req in (
            "DORACK_BIND_PORT",
            "POSTGRES_DB",
            "POSTGRES_USERNAME",
            "POSTGRES_PASSWORD",
            "DORACK_AUTH_SECRET",
            "DORACK_ADMIN_PASSWORD",
            "DORACK_COOKIE_SECURE",
            "DORACK_HEALTH_ENABLED",
        ):
            if req not in kv:
                errs.append(f".env.example: missing key {req}")
        if kv.get("DORACK_HEALTH_ENABLED") != "false":
            errs.append(".env.example: DORACK_HEALTH_ENABLED must be 'false'")

    for ignore_path in (GITIGNORE_PATH, DOCKERIGNORE_PATH):
        lines = {
            ln.strip()
            for ln in ignore_path.read_text(encoding="utf-8").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        }
        if ".env" not in lines:
            errs.append(f"{ignore_path.name}: must ignore '.env'")

    return errs


def run_self_tests() -> int:
    base = yaml.safe_load(COMPOSE_PATH.read_text(encoding="utf-8"))
    base_errs = validate_compose_dict(base)
    if base_errs:
        print("FAIL: baseline compose.test.yaml did not pass:", base_errs, file=sys.stderr)
        return 1

    mutations: list[tuple[str, callable]] = [
        (
            "0.0.0.0 wildcard port exposure",
            lambda d: d["services"]["dorack"].__setitem__("ports", ["18301:3001"]),
        ),
        (
            "default port 3001 on host",
            lambda d: d["services"]["dorack"].__setitem__("ports", ["127.0.0.1:3001:3001"]),
        ),
        (
            "published postgres host port",
            lambda d: d["services"]["postgres"].__setitem__("ports", ["127.0.0.1:5432:5432"]),
        ),
        (
            "postgres on non-internal network",
            lambda d: d["networks"]["db_internal"].__setitem__("internal", False),
        ),
        (
            "root container user",
            lambda d: d["services"]["dorack"].__setitem__("user", "0:0"),
        ),
        (
            "missing cap_drop ALL",
            lambda d: d["services"]["dorack"].__setitem__("cap_drop", []),
        ),
        (
            "writable root filesystem",
            lambda d: d["services"]["dorack"].__setitem__("read_only", False),
        ),
        (
            "unpinned postgres image tag",
            lambda d: d["services"]["postgres"].__setitem__("image", "postgres:17-alpine"),
        ),
        (
            "hardcoded fallback password",
            lambda d: d["services"]["dorack"]["environment"].__setitem__(
                "DORACK_ADMIN_PASSWORD", "${DORACK_ADMIN_PASSWORD:-admin123}"
            ),
        ),
    ]

    for label, mutate in mutations:
        broken = copy.deepcopy(base)
        mutate(broken)
        errs = validate_compose_dict(broken)
        if not errs:
            print(f"FAIL: mutation {label!r} unexpectedly passed validation!", file=sys.stderr)
            return 1
        print(f"  [mutation caught] {label} -> {errs[0]}")

    install = yaml.safe_load(INSTALL_PATH.read_text(encoding="utf-8"))
    base_errs = validate_install_dict(install)
    if base_errs:
        print("FAIL: baseline compose.yaml did not pass:", base_errs, file=sys.stderr)
        return 1
    services = install["services"]
    install_mutations: list[tuple[str, str, str, object]] = [
        ("open to the network by default", "dorack", "ports", ["${DORACK_BIND_PORT:-18301}:3001"]),
        ("mutable image", "dorack", "image", "ghcr.io/sdin99/dorack:main"),
        ("root container user", "init", "user", "0:0"),
        ("init with a network", "init", "network_mode", "bridge"),
        ("init started by `up`", "init", "profiles", []),
        ("published postgres host port", "postgres", "ports", ["5432:5432"]),
        ("postgres reads every secret", "postgres", "env_file", ".env"),
        ("no settings file by default", "dorack", "env_file", "${DORACK_ENV_FILE:-}"),
        ("fallback database password", "postgres", "environment",
         {**services["postgres"]["environment"], "POSTGRES_PASSWORD": "${POSTGRES_PASSWORD:-dorack}"}),
        ("published admin password", "dorack", "environment",
         {**services["dorack"]["environment"], "DORACK_ADMIN_PASSWORD": "admin"}),
    ]
    for label, service, key, value in install_mutations:
        broken = copy.deepcopy(install)
        broken["services"][service][key] = value
        errs = validate_install_dict(broken)
        if not errs:
            print(f"FAIL: compose.yaml mutation {label!r} unexpectedly passed!", file=sys.stderr)
            return 1
        print(f"  [mutation caught] compose.yaml: {label} -> {errs[0]}")

    mutations += install_mutations
    print(f"ok: all {len(mutations)} deliberate breakage mutations failed as expected")
    return 0


def main() -> int:
    if "--self-test" in sys.argv[1:]:
        rc = run_self_tests()
        if rc != 0:
            return rc

    errs = validate_repo_files()
    if errs:
        for e in errs:
            print(f"FAIL: {e}", file=sys.stderr)
        return 1
    print("ok: compose.yaml, compose.test.yaml and .env.example meet hardening rules")
    return 0


if __name__ == "__main__":
    sys.exit(main())
