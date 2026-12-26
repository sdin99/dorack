// Thin wrapper around isomorphic-git so the rest of the api can talk to
// the local runbooks repo without leaking the verbose options object
// every call. All operations are async and throw on failure; the caller
// (routes, bootstrap, background tick) decides whether the error is
// recoverable.
//
// Why isomorphic-git over shell git:
//   - Alpine base image has no git binary; pure-JS keeps the runtime
//     identical across dev / prod / public self-hosters.
//   - Auth is a callback (PAT username/password) instead of an env-mangled
//     git-credentials helper — simpler and harder to leak.
//   - No shell escape surface.

import git from "isomorphic-git";
import nodeHttp from "isomorphic-git/http/node";
import * as fs from "node:fs";
import * as path from "node:path";
import { withLock, treeLockKey } from "../lib/locks.js";
import { readFrontMatter } from "../runbooks/front-matter.js";

export interface GitConfig {
  remote: string;
  branch: string;
  username?: string;     // GitHub: anything non-empty + PAT as password works
  token?: string;        // HTTPS PAT
  authorName?: string;   // commit author
  authorEmail?: string;
}

// What went wrong, for the UI to put in the reader's language. `reason` keeps
// the library's own text beside it.
export type GitErrorCode =
  | "auth" | "not_found" | "network" | "tls" | "address" | "refused"
  | "branch" | "dirty" | "diverged" | "overlap" | "unmergeable" | "incomplete" | "not_empty" | "nothing" | "exists" | "name";
export interface GitFailure { ok: false; reason: string; code?: GitErrorCode; branches?: string[] }

// Both sides changed the same lines of a file, or one deleted what the other
// changed. `here` and `remote` are its two texts, null where it is deleted
// and absent for a file that is not text. `at` names the two commits that were
// compared; an answer is only used while they are still the ones.
export interface Overlap { path: string; here?: string | null; remote?: string | null }
export type KeepSide = "here" | "remote";
export interface Keep { at: string; files: Record<string, KeepSide> }
type PullResult = { ok: true; merged?: boolean; combined?: string[] } | (GitFailure & { overlaps?: Overlap[]; at?: string });

export function gitFailure(e: unknown): GitFailure {
  const { code = "", message, data } = (e ?? {}) as { code?: string; message?: string; data?: { statusCode?: number } };
  return { ok: false, reason: message ?? String(e), code: errorCode(code, data?.statusCode ?? 0) };
}

function errorCode(code: string, status: number): GitErrorCode | undefined {
  if (code === "HttpError") {
    if (status === 401 || status === 403) return "auth";
    if (status === 404) return "not_found";
    return status === 429 || status >= 500 ? "network" : undefined;
  }
  // No token to answer the server's challenge with.
  if (code === "UserCanceledError") return "auth";
  // The address answered, but with a web page.
  if (code === "SmartHttpError") return "not_found";
  if (code === "UrlParseError" || code === "UnknownTransportError") return "address";
  if (code === "PushRejectedError") return "diverged";
  if (code === "GitPushError") return "refused";
  if (/CERT|SIGNATURE|_TLS_|_SSL_/.test(code)) return "tls";
  if (/^E(NOTFOUND|AI_AGAIN|CONN|TIMEDOUT|HOSTUNREACH|NETUNREACH|PIPE)/.test(code)) return "network";
  return undefined;
}

// A server that accepts the connection and then says nothing would hold the
// git lock for good. Uploading a pack may take longer than asking for refs.
const http: typeof nodeHttp = {
  request: (req) => {
    let timer: NodeJS.Timeout;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("the git server did not answer in time"), { code: "ETIMEDOUT" })),
        req.method === "POST" ? 60_000 : 10_000);
    });
    return Promise.race([nodeHttp.request(req), limit]).finally(() => clearTimeout(timer));
  },
};

export interface GitStatus {
  configured: boolean;          // remote set somewhere (env or DB)
  repo: boolean;                // dir is a git working tree
  empty?: boolean;              // not a repo and holds no files: clone, not adopt
  branch?: string;
  dirty: number;                // file count w/ uncommitted changes
  dirtyFiles: string[];         // those file paths (UI surfaces per-runbook diff)
  ahead: number;                // local commits not on origin
  behind: number;               // origin commits not in local
  lastFetchAt?: string;         // ISO timestamp of last successful fetch
  remote?: string;              // remote URL (masked elsewhere if needed)
  error?: string;               // surfaces fetch/auth failures w/o crashing status
  errorCode?: GitErrorCode;
}

function onAuth(cfg: GitConfig) {
  return () => {
    if (!cfg.token) return { cancel: true } as const;
    // GitHub accepts "x-access-token" as the username with a PAT; other
    // hosts mirror the same pattern. If the operator gave us a specific
    // username, honour it (e.g. azure devops needs an actual name).
    return { username: cfg.username || "x-access-token", password: cfg.token };
  };
}

export class GitClient {
  private lastFetchAt: string | undefined;
  private lastError: GitFailure | undefined;

  constructor(public dir: string, public cfg: GitConfig | null) {}

  // All mutating operations are serialized through these two locks:
  //   gitKey  — one git mutation at a time (the background fetch tick and a
  //             user pull/commit-push/checkout would otherwise write refs and
  //             packfiles into the same .git concurrently);
  //   treeKey — shared with the runbook/attachment write routes; held only
  //             around sections that rewrite the WORKING TREE (pull's
  //             checkout, branch switch) so file saves can't land inside the
  //             dirty-check → force-checkout window and get wiped.
  // Read-only calls (status, fileDiff, listBranches) stay lock-free — status
  // is polled by the UI and must not stall behind a slow fetch.
  private get gitKey() { return `git:${this.dir}`; }
  private get treeKey() { return treeLockKey(this.dir); }

  setConfig(cfg: GitConfig | null) {
    this.cfg = cfg;
    // Clear cached error so the next status call reflects the new config.
    this.lastError = undefined;
  }

  async isRepo(): Promise<boolean> {
    // resolveRef("HEAD") would walk into refs/heads/<branch> too and
    // throw on an unborn-branch state (empty remote, fresh clone — no
    // commits yet). We just want "is this a git working tree?", so a
    // stat on .git/HEAD is the right scope.
    try {
      await fs.promises.stat(path.join(this.dir, ".git", "HEAD"));
      return true;
    } catch {
      return false;
    }
  }

  // Mirror what `git status` would summarise into a single object the UI
  // can render as a badge: clean / dirty N / ahead N / behind N. Reading
  // multiple isomorphic-git endpoints is cheap on a small runbook repo
  // (sub-100ms in practice); revisit if a user wires up a giant repo.
  async status(): Promise<GitStatus> {
    if (!this.cfg) {
      return { configured: false, repo: false, dirty: 0, dirtyFiles: [], ahead: 0, behind: 0 };
    }
    const repo = await this.isRepo();
    if (!repo) {
      return {
        configured: true,
        repo: false,
        empty: !(await dirHasContent(this.dir)),
        dirty: 0, dirtyFiles: [], ahead: 0, behind: 0,
        remote: this.cfg.remote,
        lastFetchAt: this.lastFetchAt,
        error: this.lastError?.reason,
        errorCode: this.lastError?.code,
      };
    }
    const branch = await this.workingBranch();

    // Dirty count = files whose workdir or stage differs from HEAD.
    // statusMatrix tuple: [filepath, head, workdir, stage]
    //   head:    0=absent  1=present
    //   workdir: 0=absent  1=identical-to-head  2=different
    //   stage:   0=absent  1=identical-to-head  2=different-from-head  3=different-from-workdir
    const matrix = await git.statusMatrix({ fs, dir: this.dir });
    const dirtyRows = matrix.filter(([, h, w, s]) => w !== h || s !== h);
    const dirtyFiles = dirtyRows.map((row) => row[0] as string);
    const dirty = dirtyRows.length;

    const { ahead, behind } = await this.compare(branch);

    return {
      configured: true,
      repo: true,
      branch,
      dirty,
      dirtyFiles,
      ahead,
      behind,
      lastFetchAt: this.lastFetchAt,
      remote: this.cfg.remote,
      error: this.lastError?.reason,
      errorCode: this.lastError?.code,
    };
  }

  // The branch the files on disk belong to. Commits land on it, so pushes
  // have to name it too, whatever the configuration says by then.
  private async workingBranch(): Promise<string> {
    return (await git.currentBranch({ fs, dir: this.dir })) || this.cfg?.branch || "main";
  }

  // Ahead/behind vs origin/<branch>: the commits only one side has. Without a
  // tracking ref the remote has no such branch (it is new, or empty), so
  // every commit that no other remote branch holds still has to be pushed.
  private async compare(branch: string): Promise<{ ahead: number; behind: number }> {
    const { dir } = this;
    const oidOf = (ref: string) => git.resolveRef({ fs, dir, ref }).catch(() => null);
    const local = await oidOf(`refs/heads/${branch}`);
    if (!local) return { ahead: 0, behind: 0 };
    const remote = await oidOf(`refs/remotes/origin/${branch}`);
    if (local === remote) return { ahead: 0, behind: 0 };
    try {
      const localLog = await git.log({ fs, dir, ref: local, depth: 1000 });
      if (!remote) {
        const known = new Set(await Promise.all((await this.trackedBranches()).map((b) => oidOf(`refs/remotes/origin/${b}`))));
        const at = localLog.findIndex((c) => known.has(c.oid));
        return { ahead: at < 0 ? localLog.length : at, behind: 0 };
      }
      const remoteLog = await git.log({ fs, dir, ref: remote, depth: 1000 });
      const only = (log: typeof localLog, other: typeof localLog) => {
        const shared = new Set(other.map((c) => c.oid));
        // Past the last shared commit is only what the other log cut off.
        // Unrelated histories share nothing: all of it differs.
        const end = log.map((c) => shared.has(c.oid)).lastIndexOf(true);
        return log.slice(0, end < 0 ? undefined : end).filter((c) => !shared.has(c.oid)).length;
      };
      return { ahead: only(localLog, remoteLog), behind: only(remoteLog, localLog) };
    } catch {
      return { ahead: 0, behind: 0 };
    }
  }

  private async trackedBranches(): Promise<string[]> {
    return git.listBranches({ fs, dir: this.dir, remote: "origin" }).catch(() => [] as string[]);
  }

  // Ask the server for its branches. Works without a repository, so it can
  // tell right after saving whether the address and the token are good.
  async check(): Promise<{ ok: true; branches: string[] } | GitFailure> {
    if (!this.cfg) return { ok: false, reason: "not configured" };
    try {
      const refs = await git.listServerRefs({ http, url: this.cfg.remote, prefix: "refs/heads/", onAuth: onAuth(this.cfg) });
      this.lastError = undefined;
      return { ok: true, branches: refs.map((r) => r.ref.replace("refs/heads/", "")) };
    } catch (e) {
      return (this.lastError = gitFailure(e));
    }
  }

  // Clone into this.dir. Caller verifies the dir is empty (or doesn't
  // exist) — isomorphic-git refuses to clone over an existing repo.
  // `singleBranch: false` so the UI's branch picker has every remote
  // branch available without a follow-up fetch; runbook repos are small
  // enough that the extra refs don't matter.
  async clone(): Promise<void> {
    return withLock(this.gitKey, () => this.cloneInner());
  }

  // Bring a remote's runbooks into an app that has none yet. bootstrapClone
  // does this at boot; this is the same step for a remote set afterwards.
  async connect(): Promise<{ ok: true } | GitFailure> {
    return withLock(this.gitKey, async () => {
      if (!this.cfg) return { ok: false as const, reason: "not configured" };
      const branch = this.cfg.branch;
      const full: GitFailure = { ok: false, reason: "the runbook directory is not empty", code: "not_empty" };
      if (await dirHasContent(this.dir)) return full;
      const found = await this.check();
      if (!found.ok) return found;
      if (found.branches.length && !found.branches.includes(branch)) {
        return { ok: false as const, code: "branch" as const, reason: `the remote has no branch "${branch}"`, branches: found.branches };
      }
      try {
        // Download first and write the files under the tree lock, so a
        // runbook saved meanwhile is noticed instead of overwritten.
        await this.cloneInner(true);
        if (!found.branches.length) return { ok: true as const };
        return await withLock(this.treeKey, async () => {
          const files = (await fs.promises.readdir(this.dir)).filter((f) => f !== ".git");
          if (files.length) {
            await fs.promises.rm(path.join(this.dir, ".git"), { recursive: true, force: true });
            return full;
          }
          await git.checkout({ fs, dir: this.dir, ref: branch, force: true });
          return { ok: true as const };
        });
      } catch (e) {
        return (this.lastError = gitFailure(e));
      }
    });
  }

  private async cloneInner(noCheckout = false): Promise<void> {
    if (!this.cfg) throw new Error("no git config");
    await fs.promises.mkdir(this.dir, { recursive: true });
    await git.clone({
      fs,
      http,
      dir: this.dir,
      url: this.cfg.remote,
      ref: this.cfg.branch,
      singleBranch: false,
      depth: 50,       // shallow; we don't need ancient history in the dashboard
      noCheckout,
      onAuth: onAuth(this.cfg),
    });
    // Cloning a completely empty remote leaves HEAD pointing at
    // isomorphic-git's hardcoded fallback (`refs/heads/master`) even
    // when we requested `main`. Force HEAD to the configured branch so
    // the first commit + push land on the right ref.
    await this.forceHeadBranch();
    this.lastFetchAt = new Date().toISOString();
    this.lastError = undefined;
  }

  // Write HEAD as a symbolic ref to refs/heads/<cfg.branch>. Idempotent;
  // safe to call when the branch already exists (this just rewrites HEAD
  // to point at it).
  private async forceHeadBranch(): Promise<void> {
    if (!this.cfg) return;
    const headPath = path.join(this.dir, ".git", "HEAD");
    await fs.promises.writeFile(headPath, `ref: refs/heads/${this.cfg.branch}\n`, "utf8");
  }

  // Background-safe fetch: never throws to the caller, just records the
  // failure on the client so /api/git/status can surface it.
  async fetch(): Promise<void> {
    await withLock(this.gitKey, () => this.fetchInner());
  }

  private async isShallow(): Promise<boolean> {
    return fs.promises.stat(path.join(this.dir, ".git", "shallow")).then(() => true, () => false);
  }

  // A clone holds the recent commits only, and a remote that has none of them
  // refuses a push with the older ones missing. Called while the old remote
  // is still configured, before moving to another.
  async completeHistory(): Promise<void> {
    if (!this.cfg || !(await this.isShallow())) return;
    const { remote: url } = this.cfg, auth = onAuth(this.cfg);
    // The depth git itself uses to mean "all of it".
    await withLock(this.gitKey, () => git.fetch({ fs, http, dir: this.dir, url, depth: 0x7fffffff, onAuth: auth }));
  }

  // Lock-free body, shared with pull() — re-acquiring gitKey there would
  // deadlock (the chain mutex is not reentrant). False: the remote answered
  // but does not have the branch.
  private async fetchInner(): Promise<boolean> {
    if (!this.cfg) throw new Error("no git config");
    try {
      await git.fetch({
        fs,
        http,
        dir: this.dir,
        url: this.cfg.remote,
        ref: this.cfg.branch,
        singleBranch: true,
        prune: true,
        onAuth: onAuth(this.cfg),
      });
      this.lastFetchAt = new Date().toISOString();
      this.lastError = undefined;
      return true;
    } catch (e) {
      const { code, data } = e as { code?: string; data?: { what?: string } };
      if (code === "NotFoundError" && data?.what === this.cfg.branch) {
        // The server answered; this branch has not been pushed yet.
        await git.deleteRef({ fs, dir: this.dir, ref: `refs/remotes/origin/${this.cfg.branch}` }).catch(() => {});
        this.lastFetchAt = new Date().toISOString();
        this.lastError = undefined;
        return false;
      }
      this.lastError = gitFailure(e);
      throw e;
    }
  }

  // Fetch, move the branch to the remote's commit, and check it out. If this
  // side has commits of its own the two are merged first (see join); what
  // cannot be merged comes back as a question, with nothing changed.
  //
  // Refuse to run when the working tree has uncommitted changes — a
  // `force: true` checkout in that state silently wipes the user's
  // edits. The user is told to commit (or discard via shell) first.
  async pull(keep?: Keep): Promise<PullResult> {
    return withLock(this.gitKey, () => this.pullInner(keep));
  }

  private async pullInner(keep?: Keep): Promise<PullResult> {
    if (!this.cfg) throw new Error("no git config");
    const branch = this.cfg.branch;
    // Dirty-tree fast-fail. Saves the network round-trip when the tree is
    // obviously dirty — but it is NOT the authoritative check: the fetch
    // below takes seconds, and an autosave can write a file meanwhile. The
    // check that actually protects user edits is the one inside the tree
    // lock, immediately before the force checkout.
    const dirty = await this.dirtyCount();
    if (dirty > 0) {
      return dirtyTree(dirty);
    }
    if (!(await this.fetchInner())) {
      return { ok: false, reason: `the remote has no branch "${branch}"`, code: "branch" };
    }
    let localOid: string | null = null;
    try {
      localOid = await git.resolveRef({ fs, dir: this.dir, ref: branch });
    } catch {
      // Unborn branch — no commits locally yet. Anything the remote has
      // is by definition a fast-forward.
    }
    let remoteOid: string | null = null;
    try {
      remoteOid = await git.resolveRef({ fs, dir: this.dir, ref: `refs/remotes/origin/${branch}` });
    } catch {
      // Remote branch not yet present on disk (empty remote, or fetch
      // didn't pick this branch up). Nothing to pull.
      return { ok: true };
    }
    if (localOid === remoteOid) return { ok: true };
    let target = remoteOid;
    let done: PullResult = { ok: true };
    if (localOid) {
      // Remote contains local? Walk back from remote and look for local oid.
      const remoteLog = await git.log({ fs, dir: this.dir, ref: remoteOid, depth: 1000 });
      if (!remoteLog.some((c) => c.oid === localOid)) {
        const joined = await this.join(localOid, remoteOid, keep);
        if (!joined.ok) return joined;
        // Everything the remote has is here already.
        if (joined.oid === localOid) return { ok: true };
        target = joined.oid;
        done = { ok: true, merged: true, combined: joined.combined };
      }
    }
    // Write the new commit as the branch head, then checkout to realise
    // it in the working tree. The tree lock + re-check close the TOCTOU
    // window: a save that landed during the fetch makes the tree dirty →
    // refuse (same UX as the fast-fail above); a save issued while we hold
    // the lock queues behind the checkout instead of racing it.
    return withLock(this.treeKey, async () => {
      const dirtyNow = await this.dirtyCount();
      if (dirtyNow > 0) {
        return dirtyTree(dirtyNow);
      }
      await git.writeRef({ fs, dir: this.dir, ref: `refs/heads/${branch}`, value: target, force: true });
      await git.checkout({ fs, dir: this.dir, ref: branch, force: true });
      return done;
    });
  }

  // Merge two commits into a new one. No ref, index or file changes here, so
  // a refusal leaves nothing to undo. Edits to different runbooks, or to
  // different lines of one, go together. The rest is for the caller to
  // decide, file by file, in `keep`.
  private async join(ours: string, theirs: string, keep?: Keep): Promise<
    { ok: true; oid: string; combined: string[] } | (GitFailure & { overlaps?: Overlap[]; at?: string })
  > {
    const { dir } = this;
    const at = `${ours}:${theirs}`;
    const text = async (oid: string, filepath: string) => {
      const found = await git.readBlob({ fs, dir, oid, filepath }).catch(() => null);
      return found && Buffer.from(found.blob).toString("utf8");
    };
    const ask = async (paths: string[]): Promise<GitFailure & { overlaps: Overlap[]; at: string }> => ({
      ok: false, code: "overlap", reason: `changed on both sides: ${paths.join(", ")}`, at,
      overlaps: await Promise.all(paths.map(async (p) =>
        p.endsWith(".md") ? { path: p, here: await text(ours, p), remote: await text(theirs, p) } : { path: p })),
    });
    try {
      // Give both sides the version that was chosen: what both sides agree
      // on merges like any other file.
      let [a, b] = [ours, theirs];
      const chosen = keep?.at === at ? Object.entries(keep.files) : [];
      for (const [file, side] of chosen) {
        if (side === "remote") a = await this.withFileFrom(a, theirs, file);
        else b = await this.withFileFrom(b, ours, file);
      }
      const author = this.author();
      const message = `Merge remote changes into ${this.cfg!.branch}`;
      const { tree, alreadyMerged } = await git.merge({
        fs, dir, ours: a, theirs: b, author, message, fastForward: false, noUpdateBranch: true,
      });
      if (alreadyMerged) return { ok: true, oid: ours, combined: [] };

      // Files made of lines from both sides. Two edits that fit line by line
      // can still leave front matter that no longer parses, and anything but
      // a runbook may not be text at all.
      const made: { path: string; valid: boolean }[] = await git.walk({
        fs, dir, trees: [a, b].map((ref) => git.TREE({ ref })).concat(git.TREE({ ref: tree })),
        map: async (path, [x, y, z]) => {
          if (!z || (await z.type()) !== "blob") return undefined;
          const oid = await z.oid();
          if (oid === (await x?.oid()) || oid === (await y?.oid())) return undefined;
          if (!path.endsWith(".md")) return { path, valid: false };
          try { readFrontMatter(Buffer.from((await z.content())!).toString("utf8")); return { path, valid: true }; }
          catch { return { path, valid: false }; }
        },
        reduce: async (parent, children) => [...(parent ? [parent] : []), ...children.flat()],
      });
      const broken = made.filter((f) => !f.valid).map((f) => f.path);
      if (broken.length) return ask(broken);
      const oid = await git.commit({ fs, dir, tree, parent: [ours, theirs], author, message, noUpdateBranch: true });
      return { ok: true, oid, combined: made.map((f) => f.path) };
    } catch (e) {
      const { code, data } = e as { code?: string; data?: { filepaths?: string[] } };
      if (code === "MergeConflictError" && data?.filepaths) return ask(data.filepaths);
      // No common commit, or more than one: git needs a person for these.
      if (code === "MergeNotSupportedError") return { ...gitFailure(e), code: "unmergeable" };
      throw e;
    }
  }

  // A commit on top of `oid` that has `file` as `source` has it, or not at all.
  private async withFileFrom(oid: string, source: string, file: string): Promise<string> {
    const { dir } = this;
    type Entry = Awaited<ReturnType<typeof git.readTree>>["tree"][number];
    const list = (tree: string, filepath?: string) => git.readTree({ fs, dir, oid: tree, filepath }).then((r) => r.tree, () => [] as Entry[]);
    const replace = async (parts: string[], at: string[]): Promise<Entry | undefined> => {
      const here = at.join("/") || undefined, name = parts[0];
      const [mine, other] = await Promise.all([list(oid, here), list(source, here)]);
      const entry = parts.length > 1 ? await replace(parts.slice(1), [...at, name]) : other.find((e) => e.path === name);
      const tree = [...mine.filter((e) => e.path !== name), ...(entry ? [entry] : [])];
      if (!tree.length && at.length) return undefined;
      return { mode: "040000", type: "tree", path: at.at(-1) ?? "", oid: await git.writeTree({ fs, dir, tree }) };
    };
    const root = await replace(file.split("/"), []);
    return git.commit({ fs, dir, tree: root!.oid, parent: [oid], author: this.author(), message: `choose ${file}`, noUpdateBranch: true });
  }

  private author() {
    return { name: this.cfg?.authorName || "dorack", email: this.cfg?.authorEmail || "dorack@localhost" };
  }

  // Turn a directory that already has runbooks in it into a git repository
  // pointed at the configured remote, and get its contents onto that remote.
  //
  // The gap this fills: `bootstrapClone` only clones into an EMPTY directory,
  // and nothing else in this file creates a repository. So an operator who
  // used Dorack locally first — which is a supported way to run it — had no
  // way to start backing those runbooks up short of `git init` by hand inside
  // the container. `pull` does not rescue them either: on a non-repo it fails
  // in dirtyCount() with a raw git error.
  //
  // Three outcomes, because the remote decides which one applies:
  //
  //   remote empty          init, commit, push. Nothing to reconcile.
  //   remote has commits    merge the two unrelated histories, then push.
  //   same filename on both REFUSE, and name the files.
  //
  // The third is not a limitation, it is the whole reason this can be
  // automatic. git tells us exactly which paths collide before anything is
  // written, so the dangerous case is the one case we never guess at. Two
  // files called `welcome.md` with different contents have no correct
  // resolution that a program can pick.
  //
  // ‼ All-or-nothing. Every failure path removes the .git we created, so a
  // refused adopt leaves the directory exactly as it was — a half-adopted
  // directory is a repo with a local-only history, which is a worse place to
  // be than not having started.
  async adopt(): Promise<
    | { ok: true; merged: boolean; filesCommitted: number }
    | (GitFailure & { conflicts?: string[] })
  > {
    return withLock(this.gitKey, () => this.adoptInner());
  }

  private async adoptInner(): Promise<
    | { ok: true; merged: boolean; filesCommitted: number }
    | (GitFailure & { conflicts?: string[] })
  > {
    if (!this.cfg) return { ok: false, reason: "git is not configured" };
    if (await this.isRepo()) return { ok: false, reason: "already a git repository" };
    if (!(await dirHasContent(this.dir))) {
      // Deliberately not falling through to clone(). One operation, one
      // meaning: a caller that gets "nothing to adopt" knows the directory is
      // empty, rather than being handed a clone it did not ask for.
      return { ok: false, reason: "nothing to adopt — the runbook directory is empty" };
    }

    const branch = this.cfg.branch;
    const author = this.author();
    const gitDir = path.join(this.dir, ".git");
    const undo = async () => {
      await fs.promises.rm(gitDir, { recursive: true, force: true });
    };

    try {
      await git.init({ fs, dir: this.dir, defaultBranch: branch });
      await git.addRemote({ fs, dir: this.dir, remote: "origin", url: this.cfg.remote });

      const matrix = await git.statusMatrix({ fs, dir: this.dir });
      const paths = matrix.map(([filepath]) => filepath);
      for (const filepath of paths) await git.add({ fs, dir: this.dir, filepath });
      if (paths.length === 0) {
        await undo();
        return { ok: false, reason: "nothing to adopt — no files to commit" };
      }
      const adoptedOid = await git.commit({
        fs, dir: this.dir, message: "adopt existing runbooks", author,
      });

      // Does the remote already have this branch? Asking the server is
      // cheaper than cloning and is the only way to tell an empty remote from
      // one we are about to collide with.
      const refs = await git.listServerRefs({
        http,
        url: this.cfg.remote,
        prefix: `refs/heads/${branch}`,
        onAuth: onAuth(this.cfg),
      });

      let merged = false;
      if (refs.length > 0) {
        await this.fetchInner();
        try {
          await git.merge({
            fs,
            dir: this.dir,
            ours: branch,
            theirs: `refs/remotes/origin/${branch}`,
            allowUnrelatedHistories: true,
            author,
          });
        } catch (e) {
          const conflicts = (e as { data?: { bothModified?: string[]; filepaths?: string[] } })
            .data?.bothModified ?? (e as { data?: { filepaths?: string[] } }).data?.filepaths;
          await undo();
          if (conflicts?.length) {
            return {
              ok: false,
              reason:
                `the remote already has ${conflicts.length} file(s) with the same name(s). ` +
                "Rename yours or the remote's, then try again.",
              conflicts,
            };
          }
          throw e;
        }
        merged = true;

        // ‼ merge writes the commit and the tree, NOT the working directory.
        // Measured: straight after a successful merge the merged-in files are
        // absent from disk and statusMatrix reports them as deleted. Without
        // this checkout the directory would disagree with HEAD, the runbook
        // watcher would never see the files that arrived, and the next pull
        // would refuse on a tree that looks dirty.
        //
        // The tree lock + re-check are the same pattern as pull(): a force
        // checkout against an autosave in flight silently wipes it, and
        // Dorack writes to this directory every 1.5 seconds.
        const failed = await withLock(this.treeKey, async () => {
          const changed = await this.workdirChangesSince(adoptedOid);
          if (changed.length > 0) {
            return `working tree changed during the merge (${changed.length} file(s)) — try again`;
          }
          await git.checkout({ fs, dir: this.dir, ref: branch, force: true });
          return null;
        });
        if (failed) {
          await undo();
          return { ok: false, reason: failed };
        }
      }

      const pushed = await git.push({
        fs,
        http,
        dir: this.dir,
        remote: "origin",
        ref: branch,
        onAuth: onAuth(this.cfg),
      });
      if (!pushed.ok) {
        await undo();
        return { ok: false, reason: pushed.error ?? "push rejected" };
      }

      this.lastError = undefined;
      return { ok: true, merged, filesCommitted: paths.length };
    } catch (e) {
      await undo();
      return gitFailure(e);
    }
  }

  // Files on disk that no longer match the commit we made from them.
  //
  // Not dirtyCount(): that compares against HEAD, which after a merge is the
  // merge commit, so every file the merge brought in reads as a difference —
  // and those are precisely what the checkout is about to write. Measured:
  // the first version of this guard refused every successful merge, blaming
  // a concurrent write for the state it was supposed to allow.
  //
  // ‼ The stage column is ignored on purpose. merge updates the index, so a
  // merged-in file is staged but absent from the working tree (h=0, w=0,
  // s=1) and comparing stage to HEAD flags it. What matters before a force
  // checkout is only the working tree: a file that changed under us (h=1,
  // w=2) or appeared under us (h=0, w=2).
  private async workdirChangesSince(ref: string): Promise<string[]> {
    const matrix = await git.statusMatrix({ fs, dir: this.dir, ref });
    return matrix.filter(([, h, w]) => w !== h).map(([filepath]) => filepath);
  }

  // statusMatrix walk shared by status(), pull() and checkoutBranch().
  // Tuple semantics documented on status() above.
  private async dirtyCount(): Promise<number> {
    const matrix = await git.statusMatrix({ fs, dir: this.dir });
    return matrix.filter(([, h, w, s]) => w !== h || s !== h).length;
  }

  // git add . + git commit -m <message> + git push. Returns the new oid
  // on success, or {ok:false, reason} on a known failure (non-ff push,
  // nothing to commit, auth). A push that failed leaves its commit behind;
  // calling this again, or push(), sends it.
  async commitAndPush(message: string): Promise<
    | { ok: true; oid: string; filesCommitted: number }
    | GitFailure
  > {
    // gitKey only: commit/push mutate .git (objects, refs) but never the
    // working tree, so file saves don't need to be excluded here.
    return withLock(this.gitKey, () => this.commitAndPushInner(message));
  }

  private async commitAndPushInner(message: string): Promise<
    | { ok: true; oid: string; filesCommitted: number }
    | GitFailure
  > {
    if (!this.cfg) throw new Error("no git config");
    const matrix = await git.statusMatrix({ fs, dir: this.dir });
    const changed = matrix.filter(([, h, w, s]) => w !== h || s !== h);
    const branch = await this.workingBranch();
    if (changed.length === 0) {
      if (!(await this.compare(branch)).ahead) return { ok: false, reason: "nothing to commit", code: "nothing" };
      const oid = await git.resolveRef({ fs, dir: this.dir, ref: branch });
      const sent = await this.pushInner(branch);
      return sent.ok ? { ok: true, oid, filesCommitted: 0 } : sent;
    }

    // Stage every changed path. Untracked → add. Deleted from workdir → remove.
    for (const [filepath, , workdir] of changed) {
      if (workdir === 0) {
        await git.remove({ fs, dir: this.dir, filepath });
      } else {
        await git.add({ fs, dir: this.dir, filepath });
      }
    }

    const oid = await git.commit({
      fs,
      dir: this.dir,
      message,
      author: this.author(),
    });

    const sent = await this.pushInner(branch);
    return sent.ok ? { ok: true, oid, filesCommitted: changed.length } : sent;
  }

  // Send commits that are already here, without making a new one.
  async push(): Promise<{ ok: true } | GitFailure> {
    return withLock(this.gitKey, async () => this.pushInner(await this.workingBranch()));
  }

  private async pushInner(branch: string): Promise<{ ok: true } | GitFailure> {
    if (!this.cfg) throw new Error("no git config");
    try {
      // The address is named outright: .git/config may still hold the
      // previous one, and runbooks must never go to a remote that was left.
      const res = await git.push({
        fs, http, dir: this.dir, url: this.cfg.remote, remote: "origin", ref: branch, onAuth: onAuth(this.cfg),
      });
      if (res.error) return { ok: false, reason: String(res.error), code: "refused" };
      this.lastError = undefined;
      return { ok: true };
    } catch (e) {
      const failed = gitFailure(e);
      // Learn what the other side has, so the status shows both counts.
      if (failed.code === "diverged") await this.fetchInner().catch(() => {});
      if (failed.code === "refused" && !(await this.trackedBranches()).length && (await this.isShallow())) failed.code = "incomplete";
      return failed;
    }
  }

  // Combined local + remote-tracking branch list with the current branch
  // pulled out, so the UI can render the picker without two requests.
  async listBranches(): Promise<{ current: string; branches: string[] }> {
    const current = (await git.currentBranch({ fs, dir: this.dir })) || this.cfg?.branch || "main";
    const [local, remote] = await Promise.all([
      git.listBranches({ fs, dir: this.dir }).catch(() => [] as string[]),
      git.listBranches({ fs, dir: this.dir, remote: "origin" }).catch(() => [] as string[]),
    ]);
    // `HEAD` shows up in the remote list when origin has a default HEAD;
    // drop it so the user sees the real branches only.
    const set = new Set<string>([...local, ...remote].filter((b) => b && b !== "HEAD"));
    return { current, branches: [...set].sort() };
  }

  // Create a new branch from the current HEAD. Does not checkout — the
  // caller decides whether to switch (the UI does both in one click).
  async createBranch(name: string): Promise<{ ok: true } | GitFailure> {
    if (!/^[A-Za-z0-9._/-]+$/.test(name)) {
      return { ok: false, reason: "invalid branch name", code: "name" };
    }
    return withLock(this.gitKey, async () => {
      const existing = await git.listBranches({ fs, dir: this.dir });
      if (existing.includes(name)) return { ok: false as const, reason: "branch already exists", code: "exists" as const };
      try {
        await git.branch({ fs, dir: this.dir, ref: name });
        return { ok: true as const };
      } catch (e) {
        return { ok: false as const, reason: String((e as Error)?.message ?? e) };
      }
    });
  }

  // Switch branches. Refuses on a dirty working tree (same guard as
  // pull — a force checkout otherwise wipes uncommitted edits). If the
  // branch only exists on origin, creates the local tracking ref first.
  async checkoutBranch(name: string): Promise<{ ok: true } | GitFailure> {
    return withLock(this.gitKey, async () => {
      // Fast-fail outside the tree lock; the authoritative re-check sits
      // next to the checkout below (same TOCTOU shape as pull()).
      const dirty = await this.dirtyCount();
      if (dirty > 0) return dirtyTree(dirty);
      const local = await git.listBranches({ fs, dir: this.dir });
      if (!local.includes(name)) {
        // Promote the remote-tracking ref into a local branch so checkout
        // has a head to land on; isomorphic-git's checkout doesn't
        // auto-create local branches from origin refs.
        try {
          const remoteOid = await git.resolveRef({ fs, dir: this.dir, ref: `refs/remotes/origin/${name}` });
          await git.writeRef({ fs, dir: this.dir, ref: `refs/heads/${name}`, value: remoteOid, force: true });
        } catch {
          return { ok: false as const, reason: "branch not found locally or on origin", code: "branch" as const };
        }
      }
      return withLock(this.treeKey, async () => {
        const dirtyNow = await this.dirtyCount();
        if (dirtyNow > 0) return dirtyTree(dirtyNow);
        try {
          await git.checkout({ fs, dir: this.dir, ref: name, force: false });
          return { ok: true as const };
        } catch (e) {
          return { ok: false as const, reason: String((e as Error)?.message ?? e) };
        }
      });
    });
  }

  // Read a single file's HEAD-version + working-tree version so the UI
  // can render a per-runbook diff. Either side returns null when it
  // doesn't exist (unborn branch / file deleted / never committed) and
  // the caller treats null as "empty side" in the diff.
  async fileDiff(filepath: string): Promise<{ head: string | null; working: string | null }> {
    let head: string | null = null;
    try {
      const oid = await git.resolveRef({ fs, dir: this.dir, ref: "HEAD" });
      const { blob } = await git.readBlob({ fs, dir: this.dir, oid, filepath });
      head = Buffer.from(blob).toString("utf8");
    } catch {
      // unborn branch, or filepath not in HEAD — leave head as null
    }
    let working: string | null = null;
    try {
      working = await fs.promises.readFile(path.join(this.dir, filepath), "utf8");
    } catch {
      // file deleted from working tree
    }
    return { head, working };
  }

  // Make `origin` the configured remote, after boot and after a change in
  // Settings. What was fetched from another address says nothing about the
  // new one, so those tracking refs go too.
  async syncRemoteUrl(): Promise<void> {
    if (!this.cfg || !(await this.isRepo())) return;
    await withLock(this.gitKey, async () => {
      const { dir } = this;
      const url = this.cfg?.remote;
      if (!url || (await git.getConfig({ fs, dir, path: "remote.origin.url" })) === url) return;
      for (const b of await this.trackedBranches()) await git.deleteRef({ fs, dir, ref: `refs/remotes/origin/${b}` });
      await git.addRemote({ fs, dir, remote: "origin", url, force: true });
      this.lastFetchAt = undefined;
    });
  }
}

function dirtyTree(count: number): GitFailure {
  return { ok: false, reason: `working tree has ${count} uncommitted change(s) — commit or discard first`, code: "dirty" };
}

// Helper for the bootstrap step: returns true if `dir` exists and is
// non-empty (ignoring dotfiles other than .git which counts as content).
export async function dirHasContent(dir: string): Promise<boolean> {
  try {
    const entries = await fs.promises.readdir(dir);
    return entries.length > 0;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

// Wrap path.resolve so callers don't import path just for one join.
export function joinDir(dir: string, name: string): string {
  return path.join(dir, name);
}
