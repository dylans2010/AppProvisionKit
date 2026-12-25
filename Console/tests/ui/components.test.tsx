// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Badge, ConfirmDialog, ErrorNotice, Modal, statusTone } from "../../components/ui";
import LoginPage from "../../app/login/page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("UI primitives", () => {
  it("ConfirmDialog focuses cancel, closes on Escape and calls handlers", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Revoke code"
        description="This cannot be undone."
        confirmLabel="Revoke"
        destructive
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    const dialog = screen.getByRole("dialog", { name: "Revoke code" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("ConfirmDialog disables actions and shows progress while busy", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Working"
        busy
        confirmLabel="Delete"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("ConfirmDialog renders nothing when closed", () => {
    render(
      <ConfirmDialog open={false} title="Hidden" onConfirm={() => undefined} onCancel={() => undefined} />
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Modal closes on Escape and with the close button", () => {
    const onClose = vi.fn();
    render(
      <Modal open title="Integration" onClose={onClose}>
        <p>Body content</p>
      </Modal>
    );
    expect(screen.getByText("Body content")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("feedback components", () => {
  it("ErrorNotice shows the message and retry action", () => {
    const onRetry = vi.fn();
    render(<ErrorNotice message="Storage unavailable" onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Storage unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("Badge and statusTone map statuses to tones", () => {
    expect(statusTone("active")).toBe("success");
    expect(statusTone("revoked")).toBe("danger");
    expect(statusTone("scheduled")).toBe("warning");
    expect(statusTone("expired")).toBe("danger");
    expect(statusTone("something-else")).toBe("neutral");
    render(<Badge tone="success">active</Badge>);
    expect(screen.getByText("active")).toHaveClass("badge-success");
  });
});

describe("LoginPage", () => {
  it("shows the form after checking the session and displays a sign-in error", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/auth/session") {
        return new Response(JSON.stringify({ authenticated: false }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/auth/login" && init?.method === "POST") {
        return new Response(JSON.stringify({ error: { code: "invalid_credentials", message: "Invalid username or password." } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<LoginPage />);
    expect(screen.getByText("Checking session…")).toBeInTheDocument();

    const username = await screen.findByLabelText("Username");
    const password = await screen.getByLabelText("Password");
    const submit = screen.getByRole("button", { name: "Sign in" });
    expect(submit).toBeDisabled();

    fireEvent.change(username, { target: { value: "admin" } });
    fireEvent.change(password, { target: { value: "wrong-password" } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Invalid username or password.");
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/login",
      expect.objectContaining({ method: "POST", credentials: "same-origin" })
    );
  });
});
