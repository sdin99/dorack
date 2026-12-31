import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { GuideLink } from "@/components/GuideLink";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { useAuth } from "@/lib/auth/AuthProvider";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { fetchNodeAgent } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { slugify, uniqueSlug } from "@/lib/slug";
import { iconForType } from "@/lib/icon-map";
import { isAgentProbe } from "../../../../api/src/agents/policy";
import { mcpUrl } from "../../../../api/src/lib/mcp-servers";
import { agentKey } from "../lab/agent";
import { asSoftware, containerNode, containerSlug, databaseNode, foundDatabases, imageName, placedNode } from "../lab/collected";
import { MCP, newMcp } from "../lab/mcp";
import { Modal } from "../lab/RunbookControls";
import { INFRA_META, newProgramId, program } from "../lab/node-detail-schema";
import type { SoftwareNode } from "../lab/software-settings";
import { PlacePicker } from "./PlacePicker";
import { mcpRuntimes, suggestedTypes, TYPE_GROUPS } from "./placement";
import "./CreateNode.css";

export interface NewNode {
  parentId: string | null;
  type?: string;
  manual?: Record<string, unknown>;
}

// The draft has no inventory identity. Only the final append goes into undo history.
export function CreateNode({ initial, onCancel, onCreated }: {
  initial: NewNode; onCancel: () => void; onCreated: (id: string, connect: boolean) => void;
}) {
  const { t } = useTranslation();
  const { isAdmin } = useAuth();
  const { NODES, archivedNodes, createNode, getPath, inventoryRead } = useDorack();
  const [name, setName] = useState("");
  const [ip, setIp] = useState("");
  const [address, setAddress] = useState("");
  const [pickedRuntime, setRuntime] = useState<string | null>(null);
  const [manualId, setManualId] = useState<string | null>(null);
  // Until somebody picks one, the type follows the place.
  const [pickedType, setType] = useState<string | null>(null);
  const [parent, setParent] = useState(() => (initial.parentId && NODES[initial.parentId]) || null);
  const [placing, setPlacing] = useState(false);
  const [all, setAll] = useState(false);
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [byHand, setByHand] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [discard, setDiscard] = useState(false);
  const saving = useRef(false);
  // Back to the name after another view took its place. Not on every mount of
  // the field, which would pull the focus away from the type being chosen.
  const form = useRef<HTMLFormElement>(null);
  const [refocus, setRefocus] = useState(0);
  useLayoutEffect(() => { if (refocus) form.current?.querySelector<HTMLElement>("[data-first]")?.focus(); }, [refocus]);

  const moved = (parent?.id ?? null) !== initial.parentId;
  const suggested = suggestedTypes(parent);
  const type = pickedType ?? (!moved && initial.type || suggested[0]);
  const mcp = type === MCP;
  const runtimes = mcpRuntimes(parent);
  const runtime = runtimes.find(key => key === pickedRuntime) ?? runtimes[0];
  const badAddress = mcp && !!address.trim() && !mcpUrl(address);
  const nodes = Object.values(NODES) as SoftwareNode[];
  const host = parent as SoftwareNode | null;

  // Containers its agent already found below this host, and nobody placed yet.
  const { data } = useQuery({ queryKey: agentKey(host?.uid ?? ""), queryFn: () => fetchNodeAgent(host!.uid),
    enabled: isAgentProbe(host?.meta.probe), refetchInterval: 5000 });
  const list = isAgentProbe(host?.meta.probe) && data?.agent?.docker?.state === "on" ? data.agent.containers ?? [] : [];
  const found = host && type === "container"
    ? list.filter(c => !placedNode(host, c, nodes) && !asSoftware(host, c, list)).sort((a, b) => a.name.localeCompare(b.name)) : [];
  // Or the database clusters in this namespace, in the same way.
  const isDatabase = type === "k8s_database";
  const databases = host && isDatabase ? foundDatabases(host, nodes) : [];
  const choices = isDatabase ? databases.map(d => ({ name: d.name, note: `${d.engine} · ${d.ready}/${d.instances}` }))
    : found.map(c => ({ name: c.name, note: [program(host ?? undefined, c.program ?? "")?.name ?? imageName(c), c.version].filter(Boolean).join(" ") }));
  const collected = !!choices.length && !byHand;
  const choice = collected ? choices.find(c => picked === null || c.name === picked) : undefined;
  const container = choice && found.find(c => c.name === choice.name);
  const database = choice && databases.find(d => d.name === choice.name);

  const server = TYPE_GROUPS.servers.includes(type);
  const byAgent = server && !collected;
  // An agent goes onto the server. What runs in a container is seen from there.
  const connect = isAdmin && (wanted ?? type !== "container");
  const hasIp = byAgent || type === "router";
  const realName = collected ? choice?.name ?? "" : name.trim();
  const taken = new Set([...nodes, ...archivedNodes].map(n => n.id));
  const autoId = realName ? uniqueSlug(collected ? containerSlug(realName) : slugify(realName) || "node", taken) : "";
  const id = manualId === null ? autoId : manualId.trim();
  const collision = taken.has(id);
  const invalid = !/^[a-z0-9][a-z0-9-]*$/.test(id);
  const missingParent = parent && (!NODES[parent.id] || NODES[parent.id].uid !== parent.uid);
  const dirty = !!name || !!ip || !!address || pickedRuntime !== null || manualId !== null || pickedType !== null || picked !== null || moved;
  const ready = !!realName && !invalid && !badAddress && !collision && !missingParent && !inventoryRead.failed && !inventoryRead.pending;

  function cancel() {
    if (saving.current) return;
    if (dirty) setDiscard(true);
    else onCancel();
  }
  function placed() {
    setPlacing(false);
    setRefocus(refocus + 1);
  }
  const back = placing ? placed : cancel;
  async function save() {
    if (!ready || saving.current) return;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    // Its settings, such as whether it is checked, come after this.
    const server = newProgramId();
    const software = { software: [server], softwareSettings: { [server]: { custom: newMcp(t("mcpServer.name")),
      ...(address.trim() && { endpoint: { type: MCP, url: address.trim() } }) } } };
    const manual = { ...(!moved && type === initial.type && initial.manual), ...(hasIp && ip.trim() && { ip: ip.trim() }) };
    try {
      if (choice) setPicked(choice.name);
      await createNode(host && container ? containerNode(host, container, id)
        : host && database ? databaseNode(host, database, id)
        : { id, name: name.trim(), type: mcp ? runtime : type, parentId: parent?.id ?? null, status: "unknown",
          meta: mcp ? software : Object.keys(manual).length ? { manual } : {} });
      onCreated(id, byAgent && connect);
    } catch {
      // An acknowledgement can be lost after the append. Don't silently
      // advance to another auto ID on retry if the first ID now exists.
      setManualId(id);
      saving.current = false;
      setBusy(false);
      setFailed(true);
    }
  }

  const typeName = (key: string) => key === MCP ? t("mcpServer.name") : t("infraChange.names." + key, { defaultValue: INFRA_META[key]?.name });
  const cards = (types: string[]) => <div className="create-types">{types.map(key => <label key={key}>
    <input type="radio" name="create-type" value={key} checked={key === type} disabled={busy} onChange={() => { setType(key); setPicked(null); }} />
    <NodeIcon kind={key === MCP ? "mcp" : iconForType(key)} size={30} /><span>{typeName(key)}</span>
  </label>)}</div>;
  const swap = !!choices.length && <button type="button" className="create-link" disabled={busy}
    onClick={() => { setByHand(collected); setRefocus(refocus + 1); }}>{t(collected ? "createNode.byHand" : isDatabase ? "createNode.fromDatabases" : "createNode.fromCollected")}</button>;
  const path = parent ? getPath(parent.id).map(n => n.name).join(" › ") || parent.name : t("createNode.root");

  return <>
    <DismissOnBack dismiss={discard ? () => setDiscard(false) : back} unsaved={dirty || busy} />
    <Modal title={t(placing ? "createNode.pickPlace" : "createNode.title")} onCancel={back}>
      {placing ? <PlacePicker current={parent?.id ?? null} onPick={key => {
        setParent(key === null ? null : NODES[key] ?? null);
        setPicked(null);
        setAll(false);
        placed();
      }} /> : <form ref={form} id="create-node" className="create-node" onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="create-place" data-testid="create-parent">
          <span>{t("createNode.place")}</span><strong>{path}</strong>
          <button type="button" disabled={busy} onClick={() => setPlacing(true)} aria-label={t("createNode.changePlace")}>{t("createNode.change")}</button>
          {missingParent && <small role="alert">{t("createNode.missing")}</small>}
        </div>
        <fieldset data-testid="create-type">
          <legend>{t("createNode.type")}</legend>
          {all ? Object.entries(TYPE_GROUPS).map(([group, types]) => <div key={group} role="group" aria-label={t("createNode.groups." + group)}>
            <h3>{t("createNode.groups." + group)}</h3>{cards(types)}
          </div>) : cards([...new Set([...suggested, type])])}
          <button type="button" className="create-link" aria-expanded={all} disabled={busy} onClick={() => setAll(!all)}>
            {t(all ? "createNode.fewer" : "createNode.more")}</button>
        </fieldset>
        {mcp && runtimes.length > 1 && <fieldset data-testid="create-runtime">
          <legend>{t("mcpServer.runtime")}</legend>
          <div className="create-types create-runtimes">{runtimes.map(key => <label key={key}>
            <input type="radio" name="create-runtime" value={key} checked={key === runtime} disabled={busy} onChange={() => setRuntime(key)} />
            <NodeIcon kind={iconForType(key)} size={30} /><span>{key === "hosted_app" ? t("mcpServer.direct") : typeName(key)}</span>
          </label>)}</div>
        </fieldset>}
        {/* It stands among the types without being one. */}
        {mcp && <p className="create-note" data-testid="create-note" aria-live="polite">{t("mcpServer.becomes", { type: typeName(runtime) })}</p>}
        {isDatabase && <p className="create-note" data-testid="create-note">{t("createNode.database")}
          {host?.meta.observed?.k8s?.databases?.observed === false && <> {t("createNode.databasesDenied")} <GuideLink page="adapters/" /></>}</p>}
        {collected ? <div className="create-field">
          <div className="create-label"><span>{t(isDatabase ? "createNode.databases" : "createNode.collected")}</span>{swap}</div>
          <div className="create-found" role="radiogroup" aria-label={t(isDatabase ? "createNode.databases" : "createNode.collected")}>{choices.map(c => <label key={c.name}>
            <input type="radio" name="create-container" data-first={c === choice || undefined} value={c.name} disabled={busy}
              checked={c === choice} onChange={() => setPicked(c.name)} />
            <span>{c.name}</span>
            <small>{c.note}</small>
          </label>)}</div>
        </div> : <div className="create-field">
          <div className="create-label"><label htmlFor="create-name">{t("createNode.name")}</label>{swap}</div>
          <input id="create-name" data-first required disabled={busy} data-testid="create-name" value={name} autoComplete="off"
            placeholder={t("createNode.namePh")} onChange={e => { setName(e.target.value); setByHand(true); }} />
        </div>}
        <div className="create-id">
          {manualId === null ? <p>ID: <span data-testid="create-auto-id">{autoId || t("nd.autoField")}</span>
            <button type="button" disabled={busy} onClick={() => setManualId(autoId)} aria-label={t("createNode.changeId")}>{t("createNode.change")}</button></p>
          : <>
            <div className="create-label"><label htmlFor="create-id">ID</label>
              <button type="button" disabled={busy} onClick={() => setManualId(null)}>{t("createNode.auto")}</button></div>
            <input id="create-id" autoFocus={!failed} autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={busy}
              value={manualId} onChange={e => setManualId(e.target.value)} aria-invalid={collision || (invalid && !!realName)} />
          </>}
          {collision ? <small role="alert">{t("nd.setupIdTaken")}</small> :
            invalid && !!realName && <small role="alert">{t("nd.setupIdInvalid")}</small>}
        </div>
        {hasIp && <label>{t("createNode.ip")}
          <input data-testid="create-ip" disabled={busy} value={ip} placeholder={t("createNode.ipPh")} autoCapitalize="none"
            autoComplete="off" spellCheck={false} onChange={e => setIp(e.target.value)} />
        </label>}
        {mcp && <label>{t("mcpServer.addressOptional")}
          <input data-testid="create-address" disabled={busy} value={address} placeholder={t("mcpServer.addressPh")} autoCapitalize="none"
            inputMode="url" autoComplete="off" spellCheck={false} aria-invalid={badAddress} onChange={e => setAddress(e.target.value)} />
          {badAddress && <small role="alert">{t("sw.invalidAddress")}</small>}
        </label>}
        {byAgent && isAdmin ? <label className="create-next">
          <input type="checkbox" checked={connect} disabled={busy} onChange={e => setWanted(e.target.checked)} />
          <span>{t("createNode.connect")}<small>{t("createNode.connectHint")}</small></span>
        </label> : <p className="create-next">{database ? t("createNode.byCheck") : collected ? t("createNode.byHost", { name: host?.name }) : t(mcp ? "mcpServer.next" : "createNode.later")}</p>}
        {inventoryRead.failed ? <div role="alert">{t("readState.inventoryFailed")}
          <button type="button" className="rw-btn" onClick={inventoryRead.retry}>{t("readState.retry")}</button>
        </div> : failed && <p role="alert">{t("createNode.failed")}</p>}
      </form>}
      <footer>
        <button className="rw-btn" disabled={busy} onClick={back}>{t(placing ? "action.back" : "action.cancel")}</button>
        {!placing && <button className="rw-btn rw-primary" form="create-node" type="submit" data-testid="create-submit"
          disabled={!ready || busy}>{t(busy ? "createNode.saving" : byAgent && connect ? "createNode.submitConnect" : "createNode.title")}</button>}
      </footer>
    </Modal>
    {discard && <Modal title={t("settings.window.draft")} onCancel={() => setDiscard(false)}>
      <footer>
        <button className="rw-btn" onClick={() => setDiscard(false)}>{t("runbook.ui.stay")}</button>
        <button className="rw-btn rw-danger" data-testid="create-discard" onClick={onCancel}>{t("settings.window.discard")}</button>
      </footer>
    </Modal>}
  </>;
}
