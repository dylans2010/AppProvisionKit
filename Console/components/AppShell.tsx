"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ENVIRONMENTS, type APEnvironment } from "@/types/contracts";
import { useConsole } from "./Providers";

interface NavItem {
  href: string;
  label: string;
  icon: string;
  exact?: boolean;
}

const NAV_SECTIONS: { label: string; items: NavItem[] }[] = [
  {
    label: "Overview",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: "▦" },
      { href: "/applications", label: "Applications", icon: "◈" },
      { href: "/system-health", label: "System Health", icon: "❤" },
    ],
  },
  {
    label: "Provisioning",
    items: [
      { href: "/codes", label: "Access Codes", icon: "⌘" },
      { href: "/code-templates", label: "Code Templates", icon: "⌗" },
      { href: "/code-campaigns", label: "Code Campaigns", icon: "◫" },
      { href: "/profiles", label: "Provisioning Profiles", icon: "◉" },
      { href: "/groups", label: "Access Groups", icon: "◎" },
      { href: "/capabilities", label: "Capabilities", icon: "✦" },
      { href: "/access-requests", label: "Access Requests", icon: "✉" },
      { href: "/devices", label: "Devices", icon: "▣" },
      { href: "/sessions", label: "Sessions", icon: "◷" },
    ],
  },
  {
    label: "Application Control",
    items: [
      { href: "/feature-flags", label: "Feature Flags", icon: "⚑" },
      { href: "/remote-configuration", label: "Remote Configuration", icon: "⌥" },
      { href: "/release-channels", label: "Release Channels", icon: "⇪" },
      { href: "/update-policies", label: "Update Policies", icon: "↥" },
      { href: "/rollouts", label: "Rollouts", icon: "◐" },
      { href: "/maintenance", label: "Maintenance", icon: "⚠" },
      { href: "/announcements", label: "Announcements", icon: "✦" },
      { href: "/scheduled-operations", label: "Scheduled Operations", icon: "◔" },
      { href: "/policies", label: "Access Policy", icon: "⚙" },
    ],
  },
  {
    label: "Security",
    items: [
      { href: "/security-center", label: "Security Center", icon: "⛨" },
      { href: "/activity", label: "Audit Logs", icon: "≡" },
      { href: "/security-policies", label: "Security Policies", icon: "§" },
      { href: "/signing-keys", label: "Signing Keys", icon: "✎" },
      { href: "/admin-sessions", label: "Administrative Sessions", icon: "◫" },
    ],
  },
  {
    label: "Developer Infrastructure",
    items: [
      { href: "/webhooks", label: "Webhooks", icon: "⇄" },
      { href: "/api-credentials", label: "API Credentials", icon: "⚿" },
      { href: "/sdk-integration", label: "SDK Integration", icon: "◇" },
      { href: "/api-documentation", label: "API Documentation", icon: "▤" },
      { href: "/storage-management", label: "Storage Management", icon: "▥" },
      { href: "/settings/vercel", label: "Vercel Integration", icon: "▲" },
      { href: "/settings", label: "Settings", icon: "⚑" },
    ],
  },
];

const TITLES: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/applications": "Applications",
  "/system-health": "System Health",
  "/codes": "Access Codes",
  "/code-templates": "Code Templates",
  "/code-campaigns": "Code Campaigns",
  "/profiles": "Provisioning Profiles",
  "/groups": "Access Groups",
  "/capabilities": "Capabilities",
  "/access-requests": "Access Requests",
  "/devices": "Devices",
  "/sessions": "Sessions",
  "/feature-flags": "Feature Flags",
  "/remote-configuration": "Remote Configuration",
  "/release-channels": "Release Channels",
  "/update-policies": "Update Policies",
  "/rollouts": "Rollouts",
  "/maintenance": "Maintenance",
  "/announcements": "Announcements",
  "/scheduled-operations": "Scheduled Operations",
  "/policies": "Access Policy",
  "/security-center": "Security Center",
  "/activity": "Audit Logs",
  "/security-policies": "Security Policies",
  "/signing-keys": "Signing Keys",
  "/admin-sessions": "Administrative Sessions",
  "/webhooks": "Webhooks",
  "/api-credentials": "API Credentials",
  "/sdk-integration": "SDK Integration",
  "/api-documentation": "API Documentation",
  "/storage-management": "Storage Management",
  "/settings": "Settings",
  "/settings/vercel": "Vercel Integration",
  "/onboarding": "Onboarding",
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

  const title = TITLES[pathname] ?? (pathname.startsWith("/settings/") ? "Settings" : "Console");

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

        <nav className="nav" aria-label="Main" style={{ gap: 0 }}>
          {NAV_SECTIONS.map((section) => (
            <div key={section.label} style={{ marginBottom: 10 }}>
              <div className="sidebar-section-label">{section.label}</div>
              {section.items.map((item) => {
                const active = item.href === "/settings" ? pathname === "/settings" : pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="nav-link"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setSidebarOpen(false)}
                  >
                    <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                    {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-user">
            Signed in as {session.username} <span className="cell-muted">· {session.role ?? "viewer"}{session.mfaEnabled ? " · MFA" : ""}</span>
          </div>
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
