import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./lib/query-client";
import { AuthProvider } from "./lib/auth/AuthProvider";
import { AuthGate } from "./features/auth/AuthGate";
import { ready } from "./i18n";
import "./styles/global.css";
import "./styles/topology.css";

void ready.then(() => createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
));
