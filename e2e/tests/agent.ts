import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";

/** The release that goes with this Dorack. An older one is offered an update. */
export const CURRENT = "0.5.0";

// What dorack-agent does, without the host behind it.
export class Agent {
  id = "";
  next = "";
  instance = randomUUID();
  /** The version that the last answer asked for. */
  asked?: string;
  key: KeyObject;
  publicKey: string;
  constructor(private api: APIRequestContext, from?: Agent) {
    const pair = generateKeyPairSync("ed25519");
    this.key = from?.key ?? pair.privateKey;
    this.publicKey = from?.publicKey ?? pair.publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
    if (from) Object.assign(this, { id: from.id, next: from.next });
  }
  private post(path: string, purpose: string, body: string, headers = {}, key = this.key) {
    const signature = sign(null, Buffer.from(purpose + "\n" + body), key).toString("base64");
    return this.api.post("/api/agent/" + path, { data: Buffer.from(body), headers: { "x-dorack-signature": signature, ...headers } });
  }
  async enroll(code: string, key = this.key) {
    const r = await this.post("enroll", "dorack-agent-enroll", JSON.stringify({ code, publicKey: this.publicKey,
      instance: this.instance, version: "0.1.0", host: { name: "web-01", os: "Debian GNU/Linux 12", kernel: "6.1.0" } }), {}, key);
    const body = await r.json();
    if (r.ok()) Object.assign(this, { id: body.agentId, next: body.next });
    return { status: r.status(), ...body };
  }
  send(number = this.next, key = this.key, more = {}) {
    const body = JSON.stringify({ instance: this.instance, version: "0.1.0",
      metrics: { cpuPercent: 12, memoryUsed: 2 ** 30, memoryTotal: 2 ** 32, uptimeSeconds: 90_061 }, ...more });
    return this.post("report", `dorack-agent-report\n${this.id}\n${number}`, body,
      { "x-dorack-agent": this.id, "x-dorack-number": number }, key);
  }
  // A refused number comes with the right one, as after a restart of the app.
  async report(more = {}) {
    let r = await this.send(this.next, this.key, more);
    if (r.status() === 409) r = await this.send((await r.json()).next, this.key, more);
    const body = await r.json();
    if (body.next) [this.next, this.asked] = [body.next, body.update];
    return r.status();
  }
}

export async function setup(admin: APIRequestContext, meta = {}) {
  const id = "agent-" + randomUUID().slice(0, 8);
  const created = await admin.post("/api/nodes", { data: { id, type: "vm", name: id, meta } });
  expect(created.ok()).toBe(true);
  const { uid } = await created.json();
  return {
    id, uid,
    code: async () => (await (await admin.post(`/api/agents/node/${uid}/enrollment`)).json()).code as string,
    view: async () => (await admin.get(`/api/agents/node/${uid}`)).json(),
    node: async () => (await admin.get("/api/nodes/" + id)).json(),
    patch: (probe: unknown) => admin.patch("/api/nodes/" + id, { data: { meta: { probe } } }),
    remove: () => admin.delete("/api/nodes/" + id),
  };
}
