"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AdminSessionView, APEnvironment, ApplicationView } from "@/types/contracts";
import { ApiClientError, apiRequest, buildQuery } from "@/lib/client/api";

type ToastTone = "success" | "error" | "info";
interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ConsoleContextValue {
  session: AdminSessionView | null;
  sessionLoading: boolean;
  applications: ApplicationView[];
  applicationsLoading: boolean;
  selectedApplication: ApplicationView | null;
  selectedApplicationId: string;
  setSelectedApplicationId: (id: string) => void;
  environment: APEnvironment;
  setEnvironment: (environment: APEnvironment) => void;
  request: <T>(path: string, options?: { method?: string; body?: unknown }) => Promise<T>;
  refreshApplications: () => Promise<void>;
  notify: (message: string, tone?: ToastTone) => void;
  theme: "light" | "dark";
  toggleTheme: () => void;
  logout: () => Promise<void>;
}

const ConsoleContext = createContext<ConsoleContextValue | null>(null);

const THEME_KEY = "apk.theme";
const APP_KEY = "apk.selectedApplicationId";
const ENV_KEY = "apk.environment";

export function useConsole(): ConsoleContextValue {
  const value = useContext(ConsoleContext);
  if (!value) throw new Error("useConsole must be used inside ConsoleProvider.");
  return value;
}

export function selectedApplicationQuery(selectedApplicationId: string, environment: APEnvironment): string {
  return buildQuery({ applicationId: selectedApplicationId, environment });
}

export function ConsoleProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AdminSessionView | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [applications, setApplications] = useState<ApplicationView[]>([]);
  const [applicationsLoading, setApplicationsLoading] = useState(false);
  const [selectedApplicationId, setSelectedApplicationIdState] = useState("");
  const [environment, setEnvironmentState] = useState<APEnvironment>(() => {
    if (typeof window === "undefined") return "production";
    try {
      const stored = window.localStorage.getItem(ENV_KEY);
      if (stored === "development" || stored === "beta" || stored === "production") return stored;
    } catch {
      // ignore
    }
    return "production";
  });
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    if (typeof window === "undefined") return "light";
    try {
      const stored = window.localStorage.getItem(THEME_KEY);
      if (stored === "dark" || stored === "light") return stored;
    } catch {
      // ignore
    }
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const toastCounter = useRef(1);

  const notify = useCallback((message: string, tone: ToastTone = "info") => {
    const id = toastCounter.current;
    toastCounter.current += 1;
    setToasts((current) => [...current, { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, 6500);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch {
        // Presentation preference only; ignore storage errors.
      }
      return next;
    });
  }, []);

  const setEnvironment = useCallback((next: APEnvironment) => {
    setEnvironmentState(next);
    try {
      window.localStorage.setItem(ENV_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const setSelectedApplicationId = useCallback((id: string) => {
    setSelectedApplicationIdState(id);
    try {
      window.localStorage.setItem(APP_KEY, id);
    } catch {
      // ignore
    }
  }, []);

  const loadApplications = useCallback(async () => {
    setApplicationsLoading(true);
    try {
      const payload = await apiRequest<{ applications: ApplicationView[] }>("/api/v1/admin/applications");
      setApplications(payload.applications);
      setSelectedApplicationIdState((current) => {
        if (current && payload.applications.some((app) => app.id === current)) return current;
        let stored = "";
        try {
          stored = window.localStorage.getItem(APP_KEY) ?? "";
        } catch {
          stored = "";
        }
        if (stored && payload.applications.some((app) => app.id === stored)) return stored;
        return payload.applications[0]?.id ?? "";
      });
    } finally {
      setApplicationsLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const view = await apiRequest<AdminSessionView>("/api/auth/session");
        if (cancelled) return;
        setSession(view);
        if (view.authenticated) {
          await loadApplications();
        }
      } catch (error) {
        if (cancelled) return;
        setSession(null);
        if (error instanceof ApiClientError && error.status !== 401) {
          notify(error.message, "error");
        }
      } finally {
        if (!cancelled) setSessionLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadApplications, notify]);

  const sessionRef = useRef<AdminSessionView | null>(null);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const request = useCallback(async <T,>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> => {
    try {
      const result = await apiRequest<T>(path, {
        method: options.method,
        body: options.body,
        csrfToken: sessionRef.current?.csrfToken ?? null,
      });
      return result;
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 401) {
        window.location.href = "/login";
      }
      throw error;
    }
  }, []);

  const refreshApplications = useCallback(async () => {
    await loadApplications();
  }, [loadApplications]);

  const logout = useCallback(async () => {
    try {
      await apiRequest("/api/auth/logout", { method: "POST", body: {}, csrfToken: sessionRef.current?.csrfToken ?? null });
    } catch {
      // Even if the session already expired, clear local navigation.
    }
    window.location.href = "/login";
  }, []);

  const selectedApplication = useMemo(
    () => applications.find((app) => app.id === selectedApplicationId) ?? null,
    [applications, selectedApplicationId]
  );

  const value: ConsoleContextValue = {
    session,
    sessionLoading,
    applications,
    applicationsLoading,
    selectedApplication,
    selectedApplicationId,
    setSelectedApplicationId,
    environment,
    setEnvironment,
    request,
    refreshApplications,
    notify,
    theme,
    toggleTheme,
    logout,
  };

  return (
    <ConsoleContext.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}>
            <span style={{ flex: 1 }}>{toast.message}</span>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToasts((current) => current.filter((item) => item.id !== toast.id))}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </ConsoleContext.Provider>
  );
}
