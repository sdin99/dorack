import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { useAuth } from "@/lib/auth/AuthProvider";
import { SorackDataProvider } from "@/lib/data-source/SorackData";
import { App } from "@/App";
import { LoginOverlay } from "./LoginOverlay";

// Decides what the app shows based on auth status. Data providers/queries
// only mount once authenticated, so an anonymous visitor never fires the
// inventory/runbooks/alerts calls (no 401 flood, no flicker).
// A single browser history lets settings block Back while a draft is open.
const router = createBrowserRouter([{ path: "*", element: <App /> }]);

export function AuthGate() {
  const { status } = useAuth();
  if (status === "loading") return (
    <div className="auth-splash">
      <div className="auth-spinner" aria-hidden="true" />
    </div>
  );
  if (status === "anon") return <LoginOverlay />;
  return (
    <SorackDataProvider>
      <RouterProvider router={router} />
    </SorackDataProvider>
  );
}
