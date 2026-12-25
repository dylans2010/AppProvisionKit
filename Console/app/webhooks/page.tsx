"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { CopyBlock } from "@/components/CopyBlock";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState, Modal } from "@/components/ui";
import { canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface Subscription {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  applicationId: string | null;
  description: string;
  disabledReason: string | null;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  previousSecretExpiresAt: string | null;
}

interface Delivery {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

interface EventRow {
  id: string;
  type: string;
  timestamp: string;
  applicationId: string | null;
  environment: string | null;
  payload: Record<string, unknown>;
}

interface SecretReveal {
  title: string;
  secret: string;
  subscriptionId: string;
  subscriptionName: string;
}

function emptyForm() {
  return { name: "", url: "", applicationId: "", description: "", events: [] as string[], enabled: true };
}

function WebhooksContent() {
  const { request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState<SecretReveal | null>(null);
  const [deliveryFilter, setDeliveryFilter] = useState({ subscriptionId: "", status: "" });
  const [eventTypeFilter, setEventTypeFilter] = useState("");
  const [editTarget, setEditTarget] = useState<Subscription | null>(null);
  const [editForm, setEditForm] = useState(emptyForm());
  const [deleteTarget, setDeleteTarget] = useState<Subscription | null>(null);
  const [rotateTarget, setRotateTarget] = useState<Subscription | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadSubscriptions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ subscriptions: Subscription[]; events: string[] }>(sysUrl("webhooks"));
      setSubscriptions(data.subscriptions ?? []);
      setEventTypes(data.events ?? []);
    } catch (err) {
      setError(messageOf(err, "Could not load webhook subscriptions."));
    } finally {
      setLoading(false);
    }
  }, [request]);

  const loadDeliveries = useCallback(async () => {
    try {
      const data = await request<{ items: Delivery[] }>(sysUrl("webhooks/deliveries", { subscriptionId: deliveryFilter.subscriptionId || null, status: deliveryFilter.status || null, limit: 100 }));
      setDeliveries(data.items ?? []);
    } catch {
      setDeliveries([]);
    }
  }, [request, deliveryFilter]);

  const loadEvents = useCallback(async () => {
    try {
      const data = await request<{ items: EventRow[] }>(sysUrl("webhooks/events", { type: eventTypeFilter || null, limit: 60 }));
      setEvents(data.items ?? []);
    } catch {
      setEvents([]);
    }
  }, [request, eventTypeFilter]);

  useEffect(() => {
    void loadSubscriptions();
  }, [loadSubscriptions, refreshKey]);
  useEffect(() => {
    void loadDeliveries();
  }, [loadDeliveries, refreshKey]);
  useEffect(() => {
    void loadEvents();
  }, [loadEvents, refreshKey]);

  const toggleEvent = (list: string[], event: string) => (list.includes(event) ? list.filter((item) => item !== event) : [...list, event]);

  const createSubscription = async () => {
    if (!writable) return;
    setFormError(null);
    if (!form.name.trim() || !form.url.trim()) {
      setFormError("Name and destination URL are required.");
      return;
    }
    if (form.events.length === 0) {
      setFormError("Select at least one event type.");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = { name: form.name.trim(), url: form.url.trim(), events: form.events, description: form.description.trim() };
      if (form.applicationId.trim()) body.applicationId = form.applicationId.trim();
      const data = await request<{ subscription: Subscription; secret: string }>(sysUrl("webhooks"), { method: "POST", body });
      setReveal({ title: "Webhook signing secret created", secret: data.secret, subscriptionId: data.subscription.id, subscriptionName: data.subscription.name });
      setForm(emptyForm());
      notify("Webhook subscription created.", "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setFormError(messageOf(err, "Could not create the webhook subscription. Destinations must be public HTTPS endpoints; private, loopback and metadata addresses are blocked."));
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (subscription: Subscription) => {
    if (!writable) return;
    setBusy(true);
    try {
      await request(sysUrl(`webhooks/${subscription.id}`), { method: "PATCH", body: { enabled: !subscription.enabled } });
      notify(subscription.enabled ? "Webhook disabled." : "Webhook enabled. Failure counter cleared.", "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not update the subscription."), "error");
    } finally {
      setBusy(false);
    }
  };

  const openEdit = (subscription: Subscription) => {
    setEditTarget(subscription);
    setEditForm({ name: subscription.name, url: subscription.url, applicationId: subscription.applicationId ?? "", description: subscription.description ?? "", events: subscription.events, enabled: subscription.enabled });
    setFormError(null);
  };

  const saveEdit = async () => {
    if (!editTarget) return;
    setFormError(null);
    if (editForm.events.length === 0) {
      setFormError("Select at least one event type.");
      return;
    }
    setBusy(true);
    try {
      await request(sysUrl(`webhooks/${editTarget.id}`), {
        method: "PATCH",
        body: { name: editForm.name.trim(), url: editForm.url.trim(), applicationId: editForm.applicationId.trim() || null, description: editForm.description.trim(), events: editForm.events, enabled: editForm.enabled },
      });
      notify("Webhook subscription updated.", "success");
      setEditTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setFormError(messageOf(err, "Could not update the subscription."));
    } finally {
      setBusy(false);
    }
  };

  const rotateSecret = async () => {
    if (!rotateTarget) return;
    setBusy(true);
    try {
      const data = await request<{ subscription: Subscription; secret: string }>(sysUrl(`webhooks/${rotateTarget.id}/rotate`), { method: "POST", body: {} });
      setReveal({ title: "Webhook signing secret rotated", secret: data.secret, subscriptionId: rotateTarget.id, subscriptionName: rotateTarget.name });
      setRotateTarget(null);
      notify("Secret rotated. The previous secret stays valid for 24 hours for a smooth transition.", "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not rotate the secret."), "error");
      setRotateTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const deleteSubscription = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await request(sysUrl(`webhooks/${deleteTarget.id}`), { method: "DELETE" });
      notify("Webhook subscription deleted.", "success");
      setDeleteTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not delete the subscription."), "error");
    } finally {
      setBusy(false);
    }
  };

  const testDelivery = async (subscription: Subscription) => {
    setBusy(true);
    try {
      await request(sysUrl(`webhooks/${subscription.id}/test`), { method: "POST", body: {} });
      notify("Test delivery attempted. Check the delivery log for the result.", "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Test delivery failed."), "error");
    } finally {
      setBusy(false);
    }
  };

  const retryDelivery = async (delivery: Delivery) => {
    setBusy(true);
    try {
      await request(sysUrl("webhooks/retry"), { method: "POST", body: { deliveryId: delivery.id } });
      notify("Manual retry attempted.", "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Manual retry failed."), "error");
    } finally {
      setBusy(false);
    }
  };

  const processQueue = async () => {
    setBusy(true);
    try {
      const data = await request<{ processed: number; delivered: number; failed: number }>(sysUrl("webhooks/process"), { method: "POST", body: {} });
      notify(`Processed ${data.processed} due deliveries: ${data.delivered} delivered, ${data.failed} failed.`, "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not process the delivery queue."), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="banner banner-info">
        Webhook destinations must be public HTTPS endpoints. The server resolves the host and blocks loopback, private, link-local and metadata addresses, refuses redirects and non-443 ports, and sends signed payloads with an <code className="mono">x-ap-signature</code> header of the form <code className="mono">t=&lt;unix&gt;,v1=&lt;hmac&gt;,v1_old=&lt;hmac&gt;</code>. Raw access codes, authorization tokens, private keys and administrative credentials are redacted. Deliveries are attempted at-least-once with bounded retries (3 attempts); <strong>no exactly-once guarantee is made</strong>. Retries are persisted with a next-attempt time and are processed only while the console is running or when you press Process queue / call the admin endpoint. Endpoints are disabled automatically after 10 consecutive failures.
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void loadSubscriptions()} /> : null}

      {reveal ? (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">{reveal.title}</h2>
            <button type="button" className="btn btn-sm" onClick={() => setReveal(null)}>Dismiss</button>
          </div>
          <div className="card-body stack">
            <CopyBlock
              value={reveal.secret}
              label="Copy secret"
              secret
              warning={`This signing secret for ${reveal.subscriptionName} (${reveal.subscriptionId}) is shown only once. Store it in your receiver to verify x-ap-signature. It cannot be viewed again; rotate it if you lose it.`}
            />
            <p className="field-hint">Verification: compute HMAC-SHA256 over <code className="mono">{"`${timestamp}.${rawBody}`"}</code>, compare in constant time with the <code className="mono">v1</code> value, accept <code className="mono">v1_old</code> only during the 24-hour rotation grace period, and reject timestamps older than 5 minutes.</p>
          </div>
        </div>
      ) : null}

      <SectionCard title="Register webhook endpoint" description="Choose the events to receive. Payloads never include raw tokens, codes or secrets.">
        {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}
        {formError ? <div className="banner banner-error" role="alert">{formError}</div> : null}
        <div className="form-grid">
          <div className="field"><label htmlFor="wh-name">Name</label><input id="wh-name" type="text" value={form.name} maxLength={100} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Production backend" disabled={busy || !writable} /></div>
          <div className="field"><label htmlFor="wh-url">Destination URL (public HTTPS)</label><input id="wh-url" type="text" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://api.example.com/hooks/appprovision" disabled={busy || !writable} /></div>
          <div className="field"><label htmlFor="wh-app">Application ID (optional)</label><input id="wh-app" type="text" value={form.applicationId} onChange={(event) => setForm({ ...form, applicationId: event.target.value })} placeholder="Only deliver events for this application" disabled={busy || !writable} /></div>
          <div className="field"><label htmlFor="wh-desc">Description (optional)</label><input id="wh-desc" type="text" value={form.description} maxLength={500} onChange={(event) => setForm({ ...form, description: event.target.value })} disabled={busy || !writable} /></div>
        </div>
        <div className="field">
          <span className="field-label">Subscribed events ({form.events.length} selected)</span>
          <div className="inline-options" style={{ flexWrap: "wrap", gap: 10 }}>
            {eventTypes.map((event) => (
              <label key={event} className="checkbox-row" style={{ margin: 0 }}>
                <input type="checkbox" checked={form.events.includes(event)} onChange={() => setForm({ ...form, events: toggleEvent(form.events, event) })} disabled={busy || !writable} />
                <span className="mono">{event}</span>
              </label>
            ))}
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => setForm({ ...form, events: [...eventTypes] })} disabled={busy || !writable}>Select all</button>
            <button type="button" className="btn btn-sm" onClick={() => setForm({ ...form, events: [] })} disabled={busy || !writable}>Clear</button>
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void createSubscription()} disabled={busy || !writable}>{busy ? "Creating…" : "Create webhook"}</button>
        </div>
      </SectionCard>

      <SectionCard
        title="Subscriptions"
        description="Existing endpoints with their status and failure counters."
        actions={
          <>
            <button type="button" className="btn btn-sm" onClick={() => setRefreshKey((key) => key + 1)} disabled={loading}>Refresh</button>
            <button type="button" className="btn btn-sm" onClick={() => void processQueue()} disabled={busy || !writable}>Process queue</button>
          </>
        }
      >
        {loading && subscriptions.length === 0 ? (
          <LoadingState label="Loading subscriptions…" />
        ) : subscriptions.length === 0 ? (
          <EmptyState title="No webhook subscriptions" description="Register a public HTTPS endpoint above to receive signed events." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Endpoint</th><th>Events</th><th>Scope</th><th>Status</th><th>Failures</th><th>Actions</th></tr></thead>
              <tbody>
                {subscriptions.map((subscription) => (
                  <tr key={subscription.id}>
                    <td className="cell-wrap"><strong>{subscription.name}</strong><div className="mono cell-muted">{subscription.url}</div><div className="cell-muted mono">{subscription.id}</div></td>
                    <td className="cell-wrap mono">{subscription.events.join(", ")}</td>
                    <td>{subscription.applicationId ?? "all applications"}</td>
                    <td>
                      <Badge tone={subscription.enabled ? "success" : "danger"}>{subscription.enabled ? "enabled" : "disabled"}</Badge>
                      {subscription.disabledReason ? <div className="cell-muted">{subscription.disabledReason}</div> : null}
                    </td>
                    <td>{subscription.consecutiveFailures}</td>
                    <td>
                      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-sm" onClick={() => openEdit(subscription)} disabled={busy || !writable}>Edit</button>
                        <button type="button" className="btn btn-sm" onClick={() => void toggleEnabled(subscription)} disabled={busy || !writable}>{subscription.enabled ? "Disable" : "Enable"}</button>
                        <button type="button" className="btn btn-sm" onClick={() => void testDelivery(subscription)} disabled={busy || !writable}>Test delivery</button>
                        <button type="button" className="btn btn-sm" onClick={() => setRotateTarget(subscription)} disabled={busy || !writable}>Rotate secret</button>
                        <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setDeleteTarget(subscription)} disabled={busy || !writable}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard title="Delivery log" description="Every delivery attempt and its outcome. Next attempt times are persisted; deliveries stay pending until processed." actions={<button type="button" className="btn btn-sm" onClick={() => void loadDeliveries()} disabled={loading}>Refresh</button>}>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <select aria-label="Filter deliveries by subscription" value={deliveryFilter.subscriptionId} onChange={(event) => setDeliveryFilter({ ...deliveryFilter, subscriptionId: event.target.value })} style={{ width: 240 }}>
            <option value="">All subscriptions</option>
            {subscriptions.map((subscription) => <option key={subscription.id} value={subscription.id}>{subscription.name}</option>)}
          </select>
          <select aria-label="Filter deliveries by status" value={deliveryFilter.status} onChange={(event) => setDeliveryFilter({ ...deliveryFilter, status: event.target.value })} style={{ width: 170 }}>
            <option value="">All statuses</option>
            <option value="pending">pending</option>
            <option value="delivered">delivered</option>
            <option value="retrying">retrying</option>
            <option value="failed">failed</option>
            <option value="blocked">blocked</option>
          </select>
        </div>
        {deliveries.length === 0 ? (
          <EmptyState title="No deliveries recorded" description="Deliveries appear when subscribed events are emitted and when you send a test delivery." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Delivery</th><th>Event</th><th>Status</th><th>Attempts</th><th>Response</th><th>Last error</th><th>Next attempt</th><th>Created</th><th>Actions</th></tr></thead>
              <tbody>
                {deliveries.map((delivery) => (
                  <tr key={delivery.id}>
                    <td className="mono cell-wrap">{delivery.id}<div className="cell-muted">{delivery.subscriptionId}</div></td>
                    <td className="mono cell-wrap">{delivery.eventType}<div className="cell-muted">{delivery.eventId}</div></td>
                    <td><Badge tone={delivery.status === "delivered" ? "success" : delivery.status === "failed" || delivery.status === "abandoned" || delivery.status === "blocked" ? "danger" : "warning"}>{delivery.status}</Badge></td>
                    <td>{delivery.attempts}</td>
                    <td>{delivery.responseStatus ?? "—"}</td>
                    <td className="cell-wrap">{delivery.lastError ?? "—"}</td>
                    <td>{formatDateTime(delivery.nextAttemptAt)}</td>
                    <td>{formatDateTime(delivery.createdAt)}</td>
                    <td>
                      {delivery.status !== "delivered" ? (
                        <button type="button" className="btn btn-sm" onClick={() => void retryDelivery(delivery)} disabled={busy || !writable}>Retry now</button>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard title="Persisted events" description="Recent domain events stored in your Blob store. Payloads are already redacted; secrets and tokens never appear." actions={<button type="button" className="btn btn-sm" onClick={() => void loadEvents()} disabled={loading}>Refresh</button>}>
        <div className="row">
          <select aria-label="Filter events by type" value={eventTypeFilter} onChange={(event) => setEventTypeFilter(event.target.value)} style={{ width: 260 }}>
            <option value="">All event types</option>
            {eventTypes.map((event) => <option key={event} value={event}>{event}</option>)}
          </select>
        </div>
        {events.length === 0 ? (
          <EmptyState title="No events recorded" description="Domain events such as code.redeemed or authorization.granted appear here when they happen." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Time</th><th>Type</th><th>Application / environment</th><th>Event ID</th><th>Payload (redacted)</th></tr></thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>{formatDateTime(event.timestamp)}</td>
                    <td className="mono">{event.type}</td>
                    <td>{event.applicationId ? `${event.applicationId} / ${event.environment ?? "—"}` : "—"}</td>
                    <td className="mono cell-wrap">{event.id}</td>
                    <td className="mono cell-wrap">{JSON.stringify(event.payload).slice(0, 180)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <Modal open={editTarget !== null} title="Edit webhook subscription" wide onClose={() => { if (!busy) setEditTarget(null); }}>
        <div className="stack">
          {formError ? <div className="banner banner-error" role="alert">{formError}</div> : null}
          <div className="form-grid">
            <div className="field"><label htmlFor="whe-name">Name</label><input id="whe-name" type="text" value={editForm.name} maxLength={100} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} disabled={busy} /></div>
            <div className="field"><label htmlFor="whe-url">Destination URL (public HTTPS)</label><input id="whe-url" type="text" value={editForm.url} onChange={(event) => setEditForm({ ...editForm, url: event.target.value })} disabled={busy} /></div>
            <div className="field"><label htmlFor="whe-app">Application ID (optional)</label><input id="whe-app" type="text" value={editForm.applicationId} onChange={(event) => setEditForm({ ...editForm, applicationId: event.target.value })} disabled={busy} /></div>
            <div className="field"><label htmlFor="whe-desc">Description</label><input id="whe-desc" type="text" value={editForm.description} maxLength={500} onChange={(event) => setEditForm({ ...editForm, description: event.target.value })} disabled={busy} /></div>
            <div className="field checkbox-row"><input id="whe-enabled" type="checkbox" checked={editForm.enabled} onChange={(event) => setEditForm({ ...editForm, enabled: event.target.checked })} disabled={busy} /><label htmlFor="whe-enabled">Enabled (enabling clears the failure counter)</label></div>
          </div>
          <div className="field">
            <span className="field-label">Subscribed events ({editForm.events.length})</span>
            <div className="inline-options" style={{ flexWrap: "wrap", gap: 10 }}>
              {eventTypes.map((event) => (
                <label key={event} className="checkbox-row" style={{ margin: 0 }}>
                  <input type="checkbox" checked={editForm.events.includes(event)} onChange={() => setEditForm({ ...editForm, events: toggleEvent(editForm.events, event) })} disabled={busy} />
                  <span className="mono">{event}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setEditTarget(null)} disabled={busy}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={() => void saveEdit()} disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog open={deleteTarget !== null} title="Delete webhook subscription?" description={deleteTarget ? `Delete ${deleteTarget.name} (${deleteTarget.id})? Its signing secret stops working immediately. Delivery history stays in the log.` : ""} confirmLabel="Delete" destructive busy={busy} onConfirm={() => void deleteSubscription()} onCancel={() => setDeleteTarget(null)} />
      <ConfirmDialog
        open={rotateTarget !== null}
        title="Rotate webhook signing secret?"
        description={rotateTarget ? `A new secret is generated for ${rotateTarget.name} and shown once. The previous secret stays valid for 24 hours (sent as v1_old in the signature header) so the receiver can switch over.` : ""}
        confirmLabel="Rotate secret"
        busy={busy}
        onConfirm={() => void rotateSecret()}
        onCancel={() => setRotateTarget(null)}
      />
    </div>
  );
}

export default function WebhooksPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Webhooks" description="Signed event delivery with SSRF protection, bounded retries and failure handling." />
        <WebhooksContent />
      </div>
    </AppShell>
  );
}
