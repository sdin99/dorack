import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchMe, login as apiLogin, logout as apiLogout, setUnauthorizedHandler, type FailedSecondStep, type MeResponse, type Role, type SecondStep,
} from "@/lib/data-source/api";

type Status = "loading" | "authed" | "anon";

interface AuthState {
  status: Status;
  id?: string;
  username?: string;
  role?: Role;
  /** Nodes, connections, runbooks, checks and jobs. */
  canEdit: boolean;
  /** Settings of the whole installation, servers and other people. */
  isAdmin: boolean;
  failed: FailedSecondStep | null;
  login: (username: string, password: string, second?: SecondStep) => Promise<void>;
  logout: () => Promise<void>;
  /** After somebody else let us in, as the link of an invitation does. */
  refresh: () => Promise<void>;
}

const AuthCtx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], retry: false, staleTime: 60_000, queryFn: async () => {
    const next = await fetchMe(), before = qc.getQueryData<MeResponse | null>(["me"]);
    // Somebody else signed in, perhaps in another tab. They must not see what was loaded for the one before.
    if (before?.user && before.user.id !== next?.user.id) qc.removeQueries({ predicate: q => q.queryKey[0] !== "me" });
    return next;
  } });

  // A 401 from any data call flips us back to anon by refetching "me".
  useEffect(() => {
    setUnauthorizedHandler(() => { qc.invalidateQueries({ queryKey: ["me"] }); });
    return () => setUnauthorizedHandler(null);
  }, [qc]);

  // The same person with other rights. What only an administrator may read goes, the rest is read again.
  const role = me.data?.user.role, before = useRef(role);
  useEffect(() => {
    if (before.current && role && before.current !== role) {
      qc.removeQueries({ type: "inactive", predicate: q => q.queryKey[0] !== "me" });
      void qc.invalidateQueries({ predicate: q => q.queryKey[0] !== "me" });
    }
    before.current = role;
  }, [role, qc]);

  const value = useMemo<AuthState>(() => ({
    status: me.isLoading ? "loading" : me.data ? "authed" : "anon",
    id: me.data?.user.id,
    username: me.data?.user.username,
    role: me.data?.user.role,
    canEdit: !!me.data && me.data.user.role !== "viewer",
    isAdmin: me.data?.user.role === "admin",
    failed: me.data?.failed ?? null,
    login: async (username, password, second) => {
      await apiLogin(username, password, second);
      await qc.invalidateQueries({ queryKey: ["me"] });
    },
    refresh: () => qc.invalidateQueries({ queryKey: ["me"] }),
    logout: async () => {
      await apiLogout();
      // Flip to anon synchronously: set "me" to null (status → anon → the
      // gate swaps to LoginOverlay this render). Then drop every OTHER
      // cached query so a different user can't see stale data. We must not
      // clear()/remove the "me" query itself — that would reset the
      // observer and the gate wouldn't re-render until a refetch.
      qc.setQueryData(["me"], null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
    },
  }), [me.isLoading, me.data, qc]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be inside <AuthProvider>");
  return ctx;
}
