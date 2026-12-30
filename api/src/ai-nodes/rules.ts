// What an AI may ask for about nodes. Pure, and shared with the web app.
//
// Checks, their addresses, maintenance and secrets are not in here at all, so
// no request can reach them.

import { NODE_TYPES } from "../lib/node-types.js";

export type Mode = "off" | "propose" | "direct";
export const KINDS = ["create", "edit", "delete", "install"] as const;
export type Kind = typeof KINDS[number];
/** Chosen by a person for the install command. No address means that no command can be made. */
export interface InstallOptions { url: string; docker: boolean; processes: boolean; updates: boolean }
/** What somebody allowed. Nodes that the connection added itself come on top of `uids`. */
export type NodePolicy = Record<Kind, Mode> & { ip: boolean; uids: string[]; install_options: InstallOptions };

export const MOST = 20, PROPOSALS = 5, PROPOSAL_DAYS = 7;
/** In 24 hours, for one connection. */
export const A_DAY: Record<Kind, number> = { create: 100, edit: 100, delete: 20, install: 100 };
export const NAME = 64, TAGS = 20;

/** Kinds of nodes by the one name that is shown. The short forms stay for older data. */
const SHORT: Record<string, string> = { ct: "container", ns: "k8s_namespace", pvc: "k8s_pvc", svc: "k8s_service" };
export const typeOf = (type: string) => SHORT[type] ?? type;
export const TYPES = NODE_TYPES.filter(type => !(type in SHORT));
/** The ones an agent can run on. */
export const isServer = (type: string) => ["host", "vm", "container"].includes(typeOf(type));
export const takesIp = (type: string) => isServer(type) || type === "router";

type Meta = { manual?: { ip?: unknown }; observed?: { ip?: unknown }; probe?: unknown; softwareProbes?: unknown };
/** The address of a node: the one somebody entered, or else the one its agent told. */
export function ipOf(meta: unknown) {
  const { manual, observed } = (meta ?? {}) as Meta;
  return String(manual?.ip || observed?.ip || "").trim().split("/")[0] || null;
}
export const enteredIp = (meta: unknown) => String(((meta ?? {}) as Meta).manual?.ip ?? "").trim() || null;

const kindOf = (probe: unknown) => (probe as { type?: unknown } | null | undefined)?.type;
/** A Proxmox check sends its token to the address of the node. So only a person changes that one. */
export function sendsToken(meta: unknown) {
  const { probe, softwareProbes } = (meta ?? {}) as Meta;
  return [probe, ...Object.values((softwareProbes ?? {}) as object)].some(one => kindOf(one) === "proxmox");
}
/** A Kubernetes check without a namespace takes the name of the node for it. So another name is another check. */
export function checksByName(meta: unknown) {
  const { probe, softwareProbes } = (meta ?? {}) as Meta;
  return [probe, ...Object.values((softwareProbes ?? {}) as object)].some(one => kindOf(one) === "k8s" && !(one as { namespace?: unknown }).namespace);
}
export function isChecked(meta: unknown) {
  const { probe, softwareProbes } = (meta ?? {}) as Meta;
  return !!kindOf(probe) || Object.values((softwareProbes ?? {}) as object).some(kindOf);
}

type Known = { uid: string; name: string; meta: unknown };
export type Clash = { by: "name" | "ip"; name: string };
/** Something that is probably the same: it goes by that name or has that address. */
export function clashOf(asked: { name?: string; ip?: string | null }, nodes: Iterable<Known>, self?: string | null): Clash | null {
  const name = asked.name?.trim().toLowerCase(), ip = asked.ip?.trim().toLowerCase();
  let same: Clash | null = null;
  for (const node of nodes) {
    if (node.uid === self) continue;
    if (name && node.name.trim().toLowerCase() === name) return { by: "name", name: node.name };
    if (ip && ipOf(node.meta)?.toLowerCase() === ip) same ??= { by: "ip", name: node.name };
  }
  return same;
}

/** One new node. `place` is what the AI wrote, for a person to see if it was not found. */
export interface NewNode { name: string; type: string; ip?: string; tags: string[]; parent?: string | null; parentAt?: number; place?: string }
/** Only what is to change. No parent is the top level, no address removes it. */
export interface Edit { name?: string; ip?: string | null; tags?: string[]; parent?: string | null }

// One line of text that reads as it is written: nothing invisible, nothing that turns it around.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/u;
export const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && !!value.trim() && value === value.trim() && [...value].length <= most && !HIDDEN.test(value);
const V4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/, V6 = /^(?=.*:)[\da-f:]{2,39}$/i;
/** A plain address, without a port or a network. */
export function isIp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (V4.test(value)) return !/(^|\.)0\d/.test(value);
  if (!V6.test(value)) return false;
  try { return !!new URL(`http://[${value}]/`); } catch { return false; }
}
export const isTags = (value: unknown): value is string[] => Array.isArray(value) && value.length <= TAGS && value.every(tag => isText(tag, NAME)) && new Set(value).size === value.length;
