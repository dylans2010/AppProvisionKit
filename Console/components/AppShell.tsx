"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ENVIRONMENTS, type APEnvironment } from "@/types/contracts";
import { useConsole } from "./Providers";

const NAV_ITEMS: { href: string; label: string; icon: string }[] = [
  { href: "/dashboard", label: "Overview", icon: "▦" },
  { href: "/applications", label: "Applications", icon: "◈" },
  { href: "/codes", label: "Access Codes", icon: "⌘" },
  { href: "/devices", label: "Devices", icon: "▣" },
  { href: "/sessions", label: "Sessions", icon: "◷" },
  { href: "/policies", label: "Policies", icon: "⚙" },
  { href: "/activity", label: "Activity", icon: "≡" },
  { href: "/settings", label: "Settings", icon: "⚑" },
];

const TITLES: Record<string, string> = {
  "/dashboard": "Overview",
  "/applications": "Applications",
  "/codes": "Access Codes",
  "/devices": "Devices",
  "/sessions": "Sessions",
  "/policies": "Policies",
  "/activity": "Activity",
  "/settings": "Settings",
};

export function AppShell({ children }: { children: ReactNode }) {
  const {
    session,
    sessionLoading,
    applications,
    applicationsLoading,
    selectedApplicationId,
    setSelectedApplicationId,
    environment,
    setEnvironment,
    theme,
    toggleTheme,
    logout,
  } = useConsole();
  const pathname = usePathname();
  const router = useRouter();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!sessionLoading && session && !session.authenticated) {
      router.replace("/login");
    }
  }, [sessionLoading, session, router]);

  if (sessionLoading || !session) {
    return (
      <div className="login-page">
        <div className="row" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span>Loading console…</span>
        </div>
      </div>
    );
  }

  if (!session.authenticated) {
    return (
      <div className="login-page">
        <p>Redirecting to sign in…</p>
      </div>
    );
  }

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    const query = search.trim();
    setSidebarOpen(false);
    router.push(query ? `/codes?q=${encodeURIComponent(query)}` : "/codes");
  };

  const title = TITLES[pathname] ?? "Console";

  return (
    <div className="shell">
      <aside className={`sidebar${sidebarOpen ? " open" : ""}`} aria-label="Console navigation">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">AP</span>
          <div>
            <div className="brand-name">AppProvisionKit</div>
            <div className="brand-sub">Developer Console</div>
          </div>
        </div>

        <div>
          <div className="sidebar-section-label">Application</div>
          <select
            aria-label="Selected application"
            value={selectedApplicationId}
            onChange={(event) => setSelectedApplicationId(event.target.value)}
            disabled={applicationsLoading || applications.length === 0}
          >
            {applications.length === 0 ? <option value="">No applications yet</option> : null}
            {applications.map((app) => (
              <option key={app.id} value={app.id}>
                {app.name}{app.archived ? " (archived)" : ""}
              </option>
            ))}
          </select>
          <div style={{ marginTop: 10 }}>
            <div className="sidebar-section-label">Environment</div>
            <div className="segmented" role="group" aria-label="Selected environment">
              {ENVIRONMENTS.map((env: APEnvironment) => (
                <button
                  key={env}
                  type="button"
                  aria-pressed={environment === env}
                  onClick={() => setEnvironment(env)}
                >
                  {env === "development" ? "Dev" : env === "beta" ? "Beta" : "Prod"}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <div className="sidebar-section-label">Manage</div>
          <nav className="nav" aria-label="Main">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="nav-link"
                aria-current={pathname === item.href ? "page" : undefined}
                onClick={() => setSidebarOpen(false)}
              >
                <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                {item.label}
              </Link>
            ))}
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-user">Signed in as {session.username}</div>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <button type="button" className="btn btn-sm btn-ghost" style={{ color: "var(--text-sidebar)" }} onClick={toggleTheme}>
              {theme === "dark" ? "☀ Light mode" : "☾ Dark mode"}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" style={{ color: "var(--text-sidebar)" }} onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button
            type="button"
            className="btn btn-sm mobile-menu-button"
            aria-label="Toggle navigation"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            ☰
          </button>
          <div className="topbar-title">{title}</div>
          <div className="topbar-spacer" />
          <form className="topbar-search" role="search" onSubmit={submitSearch}>
            <input
              type="search"
              aria-label="Search access codes and records"
              placeholder="Search codes, devices, sessions…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <button type="submit" className="btn btn-sm">Search</button>
          </form>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
