import { useEffect, useState } from "react";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { useAuth } from "@/lib/auth/AuthProvider";
import { DorackDataProvider } from "@/lib/data-source/DorackData";
import { App } from "@/App";
import { FailedSignIns } from "./FailedSignIns";
import { Invite } from "./Invite";
import { LoginOverlay } from "./LoginOverlay";

// Decides what the app shows based on auth status. Data providers/queries
// only mount once authenticated, so an anonymous visitor never fires the
// inventory/runbooks/alerts calls (no 401 flood, no flicker).
// A single browser history lets settings block Back while a draft is open.
const router = createBrowserRouter([{ path: "*", element: <App /> }]);

// What comes after the # is not sent to the server, so it is in none of its logs.
const invitation = () => location.pathname === "/invite" ? location.hash.slice(1) : null;

export function AuthGate() {
  const { status, id } = useAuth();
  const [invite, setInvite] = useState(invitation);
  useEffect(() => {
    const read = () => setInvite(invitation());
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  // Whoever is signed in here, the link is about the person it was made for.
  if (invite !== null) return <Invite key={invite} token={invite} onDone={() => void router.navigate("/", { replace: true }).then(() => setInvite(null))} />;
  if (status === "loading") return (
    <div className="auth-splash">
      <div className="auth-spinner" aria-hidden="true" />
    </div>
  );
  if (status === "anon") return <LoginOverlay />;
  return (
    <DorackDataProvider key={id}>
      <RouterProvider router={router} />
      <FailedSignIns onChangePassword={() => void router.navigate("/settings/account")} />
    </DorackDataProvider>
  );
}
