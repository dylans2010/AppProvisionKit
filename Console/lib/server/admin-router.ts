import crypto from "node:crypto";
import { NextResponse } from "next/server";
import type { APEnvironment } from "../../types/contracts";
import { requireAdminRoute } from "./admin-route";
import { AdministratorRepository, ADMIN_ROLES } from "./admin-trust";
import type { ProvisioningProfileAssignmentRecord } from "./advanced-models";
import { NotFoundError, ValidationError } from "./errors";
import { handleApiError, parseJsonBody, parseLimit, queryValue } from "./http";
import { EVENT_TYPES } from "./webhooks";
import { toCodeView } from "./repositories";

export const dynamic = "force-dynamic";

function ok(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

function requireEnv(value: string | null): APEnvironment {
  if (value !== "development" && value !== "beta" && value !== "production") {
    throw new ValidationError("environment must be development, beta, or production.");
  }
  return value;
}

function textField(body: Record<string, unknown>, key: string, min = 1, max = 200): string {
  const value = body[key];
  if (typeof value !== "string" || value.trim().length < min || value.length > max) throw new ValidationError(`${key} must be a string with ${min}-${max} characters.`);
  return value.trim();
}

/** Parses a JSON body for mutating methods; an empty body (for example DELETE without payload) becomes an empty object. */
async function readMutatingBody(request: Request, method: string): Promise<Record<string, unknown>> {
  if (method === "GET" || method === "HEAD") return {};
  let text = "";
  try {
    text = await request.clone().text();
  } catch {
    text = "";
  }
  if (!text.trim()) return {};
  return parseJsonBody(request);
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Safe metadata export for previously created code records. Plaintext codes are never stored or returned. */
function codeMetadataExport(codes: ReturnType<typeof toCodeView>[], format: string, environment: APEnvironment): NextResponse {
  if (format === "csv") {
    const columns = ["id", "label", "status", "source", "prefix", "suffix", "hint", "createdAt", "activationAt", "expiresAt", "maxRedemptions", "redemptionCount", "revokedAt", "campaignId", "templateId"];
    const lines = [columns.join(",")];
    for (const code of codes) {
      lines.push(columns.map((column) => csvCell((code as unknown as Record<string, unknown>)[column])).join(","));
    }
    return new NextResponse(lines.join("\r\n") + "\r\n", {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="access-codes-${environment}-metadata.csv"`,
      },
    });
  }
  return NextResponse.json({ environment, exportedAt: new Date().toISOString(), kind: "metadata", count: codes.length, codes });
}

/** App-scoped administrative API: /api/v1/admin/apps/{applicationId}/{resource...} */
export async function handleAppAdmin(request: Request, context: { params: Promise<{ id: string; path?: string[] }> }): Promise<NextResponse> {
  try {
    const { id: applicationId, path = [] } = await context.params;
    const { services, admin } = await requireAdminRoute(request);
    const { core, advanced, control } = services;
    await core.applications.require(applicationId);
    const method = request.method.toUpperCase();
    const body = await readMutatingBody(request, method);
    const envQuery = queryValue(request, "environment");
    const actor = admin.username;
    const [head, second, third] = path;

    switch (head) {
      case "overview": {
        const environment = requireEnv(envQuery);
        return ok({ overview: await core.overview(applicationId, environment), security: await control.securityOverview(applicationId, environment) });
      }
      case "profiles": {
        if (!second) {
          if (method === "GET") return ok({ profiles: await advanced.listProfiles(applicationId), references: await advanced.profileReferences(applicationId) });
          return ok({ profile: await advanced.createProfile(applicationId, body, actor) }, 201);
        }
        if (second === "references") return ok({ references: await advanced.profileReferences(applicationId) });
        if (third === "duplicate" && method === "POST") return ok({ profile: await advanced.duplicateProfile(applicationId, second, body, actor) }, 201);
        if (method === "GET") {
          const profiles = await advanced.listProfiles(applicationId);
          const profile = profiles.find((item) => item.id === second);
          if (!profile) throw new NotFoundError("The provisioning profile was not found.");
          return ok({ profile, references: (await advanced.profileReferences(applicationId))[second] ?? { codes: 0, groups: 0, accessRequests: 0, assignments: 0 } });
        }
        if (method === "PATCH" || method === "PUT") return ok({ profile: await advanced.updateProfile(applicationId, second, body, actor) });
        if (method === "DELETE") {
          await advanced.removeProfile(applicationId, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown profile endpoint.");
      }
      case "profile-assignments": {
        if (!second) {
          if (method === "GET") {
            const records = await advanced.store.list<ProvisioningProfileAssignmentRecord>("profile-assignments", applicationId);
            const environment = envQuery ? requireEnv(envQuery) : null;
            return ok({ assignments: records.map((record) => record.value).filter((item) => !environment || item.environment === environment) });
          }
          return ok({ assignment: await advanced.assignProfile(applicationId, body, actor) }, 201);
        }
        if (method === "DELETE") {
          await advanced.removeProfileAssignment(applicationId, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown profile assignment endpoint.");
      }
      case "groups": {
        if (!second) {
          if (method === "GET") return ok({ groups: await advanced.listGroups(applicationId) });
          return ok({ group: await advanced.createGroup(applicationId, body, actor) }, 201);
        }
        if (third === "members") {
          if (!path[3]) {
            if (method === "GET") return ok({ memberships: await advanced.listMemberships(applicationId, second, envQuery ? requireEnv(envQuery) : null) });
            return ok({ membership: await advanced.addGroupMember(applicationId, second, body, actor) }, 201);
          }
          if (path[3] === "remove" && method === "POST") return ok({ membership: await advanced.removeGroupMember(applicationId, second, body, actor) });
          if (path[3] === "bulk" && method === "POST") return ok(await advanced.bulkGroupMembers(applicationId, second, body, actor));
        }
        if (third === "activity" && method === "GET") return ok(await advanced.groupActivity(applicationId, second, parseLimit(queryValue(request, "limit"))));
        if (method === "GET") {
          const group = (await advanced.listGroups(applicationId)).find((item) => item.id === second);
          if (!group) throw new NotFoundError("The access group was not found.");
          return ok({ group, memberships: await advanced.listMemberships(applicationId, second) });
        }
        if (method === "PATCH" || method === "PUT") return ok({ group: await advanced.updateGroup(applicationId, second, body, actor) });
        if (method === "DELETE") {
          await advanced.deleteGroup(applicationId, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown group endpoint.");
      }
      case "capabilities": {
        if (!second) {
          if (method === "GET") return ok({ capabilities: await advanced.listCapabilities(applicationId) });
          return ok({ capability: await advanced.createCapability(applicationId, body, actor) }, 201);
        }
        if (method === "PATCH" || method === "PUT") return ok({ capability: await advanced.updateCapability(applicationId, second, body, actor) });
        if (method === "DELETE") {
          await advanced.deleteCapability(applicationId, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown capability endpoint.");
      }
      case "capability-grants": {
        if (!second) {
          if (method === "GET") return ok({ grants: await advanced.listCapabilityGrants(applicationId) });
          return ok({ grant: await advanced.grantCapability(applicationId, body, actor) }, 201);
        }
        if (method === "DELETE") {
          await advanced.revokeCapabilityGrant(applicationId, second, actor);
          return ok({ revoked: true });
        }
        throw new NotFoundError("Unknown capability grant endpoint.");
      }
      case "code-templates": {
        if (!second) {
          if (method === "GET") return ok({ templates: await advanced.listCodeTemplates(applicationId) });
          return ok({ template: await advanced.createCodeTemplate(applicationId, body, actor) }, 201);
        }
        if (method === "PATCH" || method === "PUT") return ok({ template: await advanced.updateCodeTemplate(applicationId, second, body, actor) });
        if (method === "DELETE") {
          await advanced.deleteCodeTemplate(applicationId, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown code template endpoint.");
      }
      case "code-campaigns": {
        if (!second) {
          if (method === "GET") return ok({ campaigns: await advanced.listCampaigns(applicationId) });
          return ok({ campaign: await advanced.createCampaign(applicationId, body, actor) }, 201);
        }
        if (third === "action" && method === "POST") {
          const action = textField(body, "action", 1, 40);
          return ok(await advanced.campaignAction(applicationId, second, action, actor));
        }
        if (third === "codes" && method === "GET") return ok(await advanced.campaignCodes(applicationId, second));
        if (method === "PATCH" || method === "PUT") return ok({ campaign: await advanced.updateCampaign(applicationId, second, body, actor) });
        if (method === "GET") {
          const campaign = (await advanced.listCampaigns(applicationId)).find((item) => item.id === second);
          if (!campaign) throw new NotFoundError("The campaign was not found.");
          return ok({ campaign, codes: await advanced.campaignCodes(applicationId, second) });
        }
        throw new NotFoundError("Unknown campaign endpoint.");
      }
      case "codes": {
        if (second === "universal" && method === "POST") return ok(await advanced.createUniversalCodes(body, actor), 201);
        if (second === "export" && method === "GET") {
          const environment = requireEnv(envQuery);
          const page = await core.listCodes(applicationId, environment, { limit: parseLimit(queryValue(request, "limit"), 200) });
          const format = (queryValue(request, "format") ?? "json").toLowerCase();
          if (format !== "json" && format !== "csv") throw new ValidationError("format must be json or csv.");
          return codeMetadataExport(page.items, format, environment);
        }
        if (third === "rotate" && method === "POST") {
          const environment = requireEnv(envQuery ?? (typeof body.environment === "string" ? body.environment : null));
          return ok(await advanced.rotateCode(applicationId, environment, second, body, actor), 201);
        }
        throw new NotFoundError("Unknown code endpoint.");
      }
      case "access-requests": {
        const environment = requireEnv(envQuery);
        if (second === "config") {
          if (method === "GET") return ok({ config: await advanced.getAccessRequestConfig(applicationId, environment) });
          if (method === "PUT" || method === "PATCH" || method === "POST") return ok({ config: await advanced.updateAccessRequestConfig(applicationId, environment, body, actor) });
        }
        if (!second && method === "GET") {
          return ok(await advanced.listAccessRequests(applicationId, environment, {
            status: queryValue(request, "status"),
            search: queryValue(request, "search"),
            limit: parseLimit(queryValue(request, "limit")),
            cursor: queryValue(request, "cursor"),
          }));
        }
        if (second && third === "decide" && method === "POST") return ok({ request: await advanced.decideAccessRequest(applicationId, environment, second, body, actor) });
        if (second && method === "GET") return ok({ request: await advanced.getAccessRequest(applicationId, environment, second) });
        throw new NotFoundError("Unknown access request endpoint.");
      }
      case "maintenance": {
        const environment = requireEnv(envQuery);
        if (second === "state" && method === "GET") {
          const context: { installationId?: string; platform?: string | null; appVersion?: string } = {};
          const installationId = queryValue(request, "installationId");
          if (installationId) context.installationId = installationId;
          const platform = queryValue(request, "platform");
          if (platform) context.platform = platform;
          const appVersion = queryValue(request, "appVersion");
          if (appVersion) context.appVersion = appVersion;
          return ok({ state: await advanced.maintenanceState(applicationId, environment, context) });
        }
        if (second === "emergency") {
          if (method === "POST") return ok(await advanced.setEmergencyPolicy(applicationId, environment, body, actor));
          if (method === "DELETE") return ok({ emergency: await advanced.clearEmergencyPolicy(applicationId, environment, body, actor) });
        }
        if (!second) {
          if (method === "GET") return ok({ policies: await advanced.listMaintenancePolicies(applicationId, environment) });
          return ok({ policy: await advanced.saveMaintenancePolicy(applicationId, environment, null, body, actor) }, 201);
        }
        if (method === "PUT" || method === "PATCH") return ok({ policy: await advanced.saveMaintenancePolicy(applicationId, environment, second, body, actor) });
        if (method === "DELETE") {
          await advanced.deleteMaintenancePolicy(applicationId, environment, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown maintenance endpoint.");
      }
      case "announcements": {
        const environment = requireEnv(envQuery);
        if (second === "active" && method === "GET") return ok({ announcements: await advanced.activeAnnouncements(applicationId, environment, { platform: queryValue(request, "platform") }) });
        if (!second) {
          if (method === "GET") return ok({ announcements: await advanced.listAnnouncements(applicationId, environment) });
          return ok({ announcement: await advanced.saveAnnouncement(applicationId, environment, null, body, actor) }, 201);
        }
        if (method === "PUT" || method === "PATCH") return ok({ announcement: await advanced.saveAnnouncement(applicationId, environment, second, body, actor) });
        if (method === "DELETE") {
          await advanced.deleteAnnouncement(applicationId, environment, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown announcement endpoint.");
      }
      case "schedules": {
        const environment = requireEnv(envQuery);
        if (second === "run" && method === "POST") return ok(await advanced.runDueSchedules(actor, { applicationId, environment }));
        if (!second) {
          if (method === "GET") return ok({ schedules: await advanced.listSchedules(applicationId, environment) });
          return ok({ schedule: await advanced.saveSchedule(applicationId, environment, null, body, actor) }, 201);
        }
        if (method === "PUT" || method === "PATCH") return ok({ schedule: await advanced.saveSchedule(applicationId, environment, second, body, actor) });
        if (method === "DELETE") {
          await advanced.deleteSchedule(applicationId, environment, second, actor);
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown schedule endpoint.");
      }
      case "feature-flags": {
        const environment = requireEnv(envQuery);
        if (second === "preview" && method === "GET") {
          const query: Record<string, unknown> = {};
          for (const key of ["installationId", "platform", "appVersion", "buildNumber", "accountId", "channel", "profileIds", "groupIds", "capabilityIds"]) {
            const value = queryValue(request, key);
            if (value) query[key] = key.endsWith("Ids") ? value.split(",").filter(Boolean) : value;
          }
          return ok(await control.previewFeatureFlags(applicationId, environment, query));
        }
        if (!second) {
          if (method === "GET") return ok({ flags: await control.listFeatureFlags(applicationId, environment) });
          return ok({ flag: await control.createFeatureFlag(applicationId, environment, body, actor) }, 201);
        }
        if (third === "action" && method === "POST") return ok({ flag: await control.featureFlagAction(applicationId, environment, second, textField(body, "action", 1, 40), actor) });
        if (third === "duplicate" && method === "POST") return ok({ flag: await control.duplicateFeatureFlag(applicationId, environment, second, body, actor) }, 201);
        if (third === "history" && method === "GET") return ok(await control.featureHistory(applicationId, environment, second));
        if (method === "GET") return ok({ flag: await control.getFeatureFlag(applicationId, environment, second) });
        if (method === "PATCH" || method === "PUT") return ok({ flag: await control.updateFeatureFlag(applicationId, environment, second, body, actor) });
        throw new NotFoundError("Unknown feature flag endpoint.");
      }
      case "configuration": {
        const environment = requireEnv(envQuery);
        if (!second && method === "GET") return ok(await control.getConfiguration(applicationId, environment));
        if (second === "draft" && (method === "PUT" || method === "POST" || method === "PATCH")) return ok({ document: await control.saveConfigurationDraft(applicationId, environment, body, actor) });
        if (second === "validate" && method === "POST") return ok(await control.validateConfigurationDraft(applicationId, environment));
        if (second === "publish" && method === "POST") return ok({ revision: await control.publishConfiguration(applicationId, environment, body, actor) }, 201);
        if (second === "revisions" && !third && method === "GET") return ok(await control.listConfigurationRevisions(applicationId, environment));
        if (second === "revisions" && third && method === "GET") return ok({ revision: await control.getConfigurationRevision(applicationId, environment, Number(third)) });
        if (second === "compare" && method === "GET") {
          const left = Number(queryValue(request, "left"));
          const right = Number(queryValue(request, "right"));
          if (!Number.isInteger(left) || !Number.isInteger(right)) throw new ValidationError("left and right must be revision numbers.");
          return ok(await control.compareConfigurationRevisions(applicationId, environment, left, right));
        }
        if (second === "rollback" && method === "POST") return ok({ revision: await control.rollbackConfiguration(applicationId, environment, Number(body.revision), body, actor) }, 201);
        if (second === "export" && method === "GET") return ok(await control.exportConfiguration(applicationId, environment));
        if (second === "import" && method === "POST") return ok({ document: await control.importConfiguration(applicationId, environment, body, actor) }, 201);
        throw new NotFoundError("Unknown configuration endpoint.");
      }
      case "releases": {
        if (second === "channels") {
          if (!third) {
            if (method === "GET") return ok({ channels: await control.listChannels(applicationId) });
            return ok({ channel: await control.createChannel(applicationId, body, actor) }, 201);
          }
          if (method === "PATCH" || method === "PUT") return ok({ channel: await control.updateChannel(applicationId, third, body, actor) });
          if (method === "GET") return ok({ channel: (await control.listChannels(applicationId)).find((item) => item.id === third) ?? null });
        }
        const environment = requireEnv(envQuery);
        if (second === "register" && method === "POST") return ok({ release: await control.registerRelease(applicationId, environment, body, actor) }, 201);
        if (second === "promote" && method === "POST") return ok(await control.promoteChannel(applicationId, body, actor));
        if (!second && method === "GET") return ok({ releases: await control.listReleases(applicationId, environment) });
        throw new NotFoundError("Unknown release endpoint.");
      }
      case "updates": {
        const environment = requireEnv(envQuery);
        if (second === "policy") {
          if (method === "GET") return ok({ policy: await control.getUpdatePolicy(applicationId, environment) });
          if (method === "PUT" || method === "PATCH" || method === "POST") return ok({ policy: await control.updateUpdatePolicy(applicationId, environment, body, actor) });
        }
        if (second === "evaluate" && method === "GET") {
          return ok({
            requirement: await control.evaluateUpdate(applicationId, environment, {
              appVersion: queryValue(request, "appVersion") ?? "1.0.0",
              buildNumber: queryValue(request, "buildNumber") ?? "1",
              platform: queryValue(request, "platform"),
              channelKey: queryValue(request, "channel"),
            }),
          });
        }
        throw new NotFoundError("Unknown update endpoint.");
      }
      case "rollouts": {
        const environment = requireEnv(envQuery);
        if (!second) {
          if (method === "GET") return ok({ rollouts: await control.listRollouts(applicationId, environment) });
          return ok({ rollout: await control.createRollout(applicationId, environment, body, actor) }, 201);
        }
        if (third === "action" && method === "POST") return ok({ rollout: await control.rolloutAction(applicationId, environment, second, textField(body, "action", 1, 40), actor) });
        if (third === "adoption" && method === "GET") return ok(await control.rolloutAdoption(applicationId, environment, second));
        if (method === "GET") {
          const rollout = (await control.listRollouts(applicationId, environment)).find((item) => item.id === second);
          if (!rollout) throw new NotFoundError("The rollout was not found.");
          return ok({ rollout });
        }
        if (method === "PATCH" || method === "PUT") return ok({ rollout: await control.updateRollout(applicationId, environment, second, body, actor) });
        throw new NotFoundError("Unknown rollout endpoint.");
      }
      case "security": {
        const environment = requireEnv(envQuery);
        if (second === "overview" && method === "GET") return ok(await control.securityOverview(applicationId, environment));
        if (second === "events" && method === "GET") {
          return ok(await control.securityEvents({
            applicationId,
            environment,
            severity: queryValue(request, "severity"),
            type: queryValue(request, "type"),
            installationId: queryValue(request, "installationId"),
            search: queryValue(request, "search"),
            limit: parseLimit(queryValue(request, "limit")),
            cursor: queryValue(request, "cursor"),
          }));
        }
        throw new NotFoundError("Unknown security endpoint.");
      }
      case "snapshot": {
        if (second === "preview" && (method === "GET" || method === "POST")) {
          const source = method === "GET" ? Object.fromEntries(new URL(request.url).searchParams.entries()) : body;
          const authorization = request.headers.get("authorization");
          const token = typeof source.authorizationToken === "string" ? source.authorizationToken : authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
          const signed = await control.buildSignedSnapshot({ ...source, applicationId }, token);
          return ok({ snapshotToken: signed.token, payload: signed.payload });
        }
        throw new NotFoundError("Unknown snapshot endpoint.");
      }
      default:
        throw new NotFoundError("Unknown administrative endpoint.");
    }
  } catch (error) {
    return handleApiError(error);
  }
}

/** Global administrative API: /api/v1/admin/system/{resource...} */
export async function handleSystemAdmin(request: Request, context: { params: Promise<{ path?: string[] }> }): Promise<NextResponse> {
  try {
    const { path = [] } = await context.params;
    const { services, admin, config } = await requireAdminRoute(request);
    const { core, advanced, control, vercel, setup } = services;
    const method = request.method.toUpperCase();
    const body = await readMutatingBody(request, method);
    const actor = admin.username;
    const [head, second, third, fourth] = path;

    switch (head) {
      case "setup": {
        if (second === "onboarding" && method === "GET") return ok(await setup.onboarding());
        if (second === "checklist" && method === "GET") return ok({ checklist: await setup.checklist() });
        if (second === "mark" && method === "POST") return ok({ checklist: await setup.markStep(textField(body, "step", 1, 40), actor) });
        if (second === "credentials" && method === "POST") return ok(await setup.generateCredentials());
        if (second === "verify-storage" && method === "POST") return ok(await setup.verifyStorage(actor));
        if (second === "migrations") {
          if (method === "GET") return ok(await setup.runMigrations());
          if (method === "POST") {
            const result = await setup.runMigrations();
            await advanced.audit("setup.migrations_run", null, null, "migrations", null, actor, { alreadyApplied: result.alreadyApplied, checked: result.checked, invalid: result.invalid.length });
            return ok(result);
          }
        }
        if (second === "snippet" && method === "GET") {
          const applicationId = queryValue(request, "applicationId");
          if (!applicationId) throw new ValidationError("applicationId query parameter is required.");
          const app = await core.applications.require(applicationId);
          const environment = (queryValue(request, "environment") ?? "production") as APEnvironment;
          if (!["development", "beta", "production"].includes(environment)) throw new ValidationError("environment must be development, beta, or production.");
          return ok({ snippet: setup.apManagerSnippet(app, environment), applicationId, environment });
        }
        throw new NotFoundError("Unknown setup endpoint.");
      }
      case "storage": {
        if (second === "summary" && method === "GET") return ok(await setup.storageSummary());
        throw new NotFoundError("Unknown storage endpoint.");
      }
      case "vercel": {
        if (!second && method === "GET") return ok({ connection: await vercel.view() });
        if (second === "connect" && method === "POST") return ok({ connection: await vercel.connectWithToken(textField(body, "token", 8, 500), actor) });
        if (second === "oauth" && third === "start" && method === "POST") return ok(await vercel.beginOAuth(actor));
        if (second === "disconnect" && method === "POST") return ok({ connection: await vercel.disconnect(actor) });
        if (second === "scopes" && method === "GET") return ok(await vercel.listScopes(actor));
        if (second === "scope" && method === "POST") {
          const type = body.type === "team" ? "team" : body.type === "personal" ? "personal" : null;
          if (!type) throw new ValidationError("type must be personal or team.");
          return ok({ connection: await vercel.selectScope({ type, id: typeof body.id === "string" ? body.id : null, slug: typeof body.slug === "string" ? body.slug : "", name: typeof body.name === "string" ? body.name : "" }, actor) });
        }
        if (second === "projects" && !third && method === "GET") return ok({ projects: await vercel.listProjects(actor) });
        if (second === "projects" && third === "create" && method === "POST") return ok({ connection: await vercel.createProject(textField(body, "name", 1, 100), body.confirm === true, actor) }, 201);
        if (second === "projects" && third === "select" && method === "POST") return ok({ connection: await vercel.selectProject(textField(body, "id", 1, 100), textField(body, "name", 1, 100), actor) });
        if (second === "stores" && !third && method === "GET") return ok({ stores: await vercel.listStores(actor) });
        if (second === "stores" && third === "create" && method === "POST") {
          return ok({ connection: await vercel.createBlobStore({ name: textField(body, "name", 1, 100), region: typeof body.region === "string" ? body.region : null, projectId: typeof body.projectId === "string" ? body.projectId : null, connectProject: body.connectProject === true }, body.confirm === true, actor) }, 201);
        }
        if (second === "stores" && third === "select" && method === "POST") return ok({ connection: await vercel.selectStore(textField(body, "id", 1, 100), actor) });
        if (second === "validate" && method === "POST") return ok({ connection: await vercel.validate(actor) });
        if (second === "token-status" && method === "GET") return ok(await vercel.projectBlobTokenStatus(actor));
        throw new NotFoundError("Unknown Vercel endpoint.");
      }
      case "webhooks": {
        if (!second && method === "GET") {
          const subscriptions = (await core.events.listSubscriptions()).map((item) => core.events.safeSubscription(item));
          return ok({ subscriptions, events: EVENT_TYPES });
        }
        if (!second && method === "POST") {
          const name = textField(body, "name", 1, 100);
          const url = textField(body, "url", 8, 2000);
          if (!Array.isArray(body.events) || body.events.some((item) => typeof item !== "string")) throw new ValidationError("events must be an array of event names.");
          const events = Array.from(new Set(body.events as string[]));
          if (events.length === 0 || events.some((event) => !(EVENT_TYPES as readonly string[]).includes(event))) throw new ValidationError("events contains an unknown event name.");
          if (body.applicationId !== undefined && body.applicationId !== null) await core.applications.require(textField(body, "applicationId", 1, 128));
          try {
            const subscription = await core.events.createSubscription({ name, url, events, applicationId: typeof body.applicationId === "string" ? body.applicationId : null, description: typeof body.description === "string" ? body.description : "" }, actor);
            const safe = core.events.safeSubscription(subscription);
            await advanced.audit("webhook.created", subscription.applicationId, null, "webhook", subscription.id, actor, { events: events.join(",") });
            return ok({ subscription: safe, secret: subscription.secret }, 201);
          } catch (error) {
            throw new ValidationError(error instanceof Error ? error.message : "The webhook destination was rejected.");
          }
        }
        if (second === "deliveries" && method === "GET") {
          return ok(await core.events.listDeliveries({ subscriptionId: queryValue(request, "subscriptionId"), status: queryValue(request, "status"), limit: parseLimit(queryValue(request, "limit")), cursor: queryValue(request, "cursor") }));
        }
        if (second === "events" && method === "GET") {
          return ok(await core.events.listEvents({ type: queryValue(request, "type"), limit: parseLimit(queryValue(request, "limit")), cursor: queryValue(request, "cursor") }));
        }
        if (second === "retry" && method === "POST") {
          const deliveryId = textField(body, "deliveryId", 1, 80);
          try {
            return ok({ delivery: await core.events.manualRetry(deliveryId) });
          } catch (error) {
            throw new NotFoundError(error instanceof Error ? error.message : "The delivery was not found.");
          }
        }
        if (second === "process" && method === "POST") return ok(await core.events.processDueDeliveries(parseLimit(queryValue(request, "limit"), 20)));
        if (second && !third) {
          if (method === "GET") {
            const subscription = await core.events.getSubscription(second);
            if (!subscription) throw new NotFoundError("The webhook subscription was not found.");
            return ok({ subscription: core.events.safeSubscription(subscription) });
          }
          if (method === "PATCH" || method === "PUT") {
            try {
              const updated = await core.events.updateSubscription(second, body, actor);
              await advanced.audit("webhook.updated", updated.applicationId, null, "webhook", second, actor, { enabled: updated.enabled });
              return ok({ subscription: updated });
            } catch (error) {
              throw error instanceof Error && error.message.includes("not found") ? new NotFoundError(error.message) : new ValidationError(error instanceof Error ? error.message : "The webhook update was rejected.");
            }
          }
          if (method === "DELETE") {
            try {
              await core.events.deleteSubscription(second, actor);
            } catch (error) {
              throw new NotFoundError(error instanceof Error ? error.message : "The webhook subscription was not found.");
            }
            await advanced.audit("webhook.deleted", null, null, "webhook", second, actor, {});
            return ok({ deleted: true });
          }
        }
        if (second && third === "rotate" && method === "POST") {
          try {
            const rotated = await core.events.rotateSecret(second, actor);
            await advanced.audit("webhook.secret_rotated", null, null, "webhook", second, actor, {});
            return ok({ subscription: rotated.subscription, secret: rotated.secret });
          } catch {
            throw new NotFoundError("The webhook subscription was not found.");
          }
        }
        if (second && third === "test" && method === "POST") {
          try {
            return ok({ delivery: await core.events.testDelivery(second) }, 201);
          } catch (error) {
            throw new NotFoundError(error instanceof Error ? error.message : "The webhook subscription was not found.");
          }
        }
        throw new NotFoundError("Unknown webhook endpoint.");
      }
      case "security": {
        if (second === "policy") {
          if (method === "GET") return ok({ policy: await core.security.policy() });
          if (method === "PUT" || method === "PATCH" || method === "POST") return ok({ policy: await core.security.updatePolicy(body, `admin:${actor}`) });
        }
        if (second === "events" && method === "GET") {
          return ok(await control.securityEvents({
            applicationId: queryValue(request, "applicationId"),
            environment: queryValue(request, "environment"),
            severity: queryValue(request, "severity"),
            type: queryValue(request, "type"),
            installationId: queryValue(request, "installationId"),
            search: queryValue(request, "search"),
            limit: parseLimit(queryValue(request, "limit")),
            cursor: queryValue(request, "cursor"),
          }));
        }
        if (second === "prune" && method === "POST") {
          const removed = await core.security.prune();
          return ok({ removed });
        }
        if (second === "assess" && method === "GET") {
          const applicationId = queryValue(request, "applicationId");
          const environment = requireEnv(queryValue(request, "environment"));
          if (!applicationId) throw new ValidationError("applicationId query parameter is required.");
          return ok(await core.security.assess(applicationId, environment, queryValue(request, "installationId")));
        }
        if (second === "keys" && method === "GET") return ok(control.signingKeyStatus());
        if (second === "integrity" && method === "GET") return ok(await control.storageIntegrity());
        if (second === "revoke-installation" && method === "POST") {
          if (body.confirm !== true) throw new ValidationError("Set confirm to true to revoke an installation.");
          const applicationId = textField(body, "applicationId", 1, 128);
          const environment = requireEnv(typeof body.environment === "string" ? body.environment : null);
          const installationId = textField(body, "installationId", 1, 100);
          const result = await core.revokeDevice(applicationId, environment, installationId, actor);
          await advanced.audit("security.installation_revoked", applicationId, environment, "device", installationId, actor, { revokedSessions: result.revokedSessions });
          return ok(result);
        }
        throw new NotFoundError("Unknown security endpoint.");
      }
      case "administrators": {
        const admins = new AdministratorRepository(core.storage, config);
        if (!second && method === "GET") return ok({ administrators: await admins.list(), roles: ADMIN_ROLES });
        if (!second && method === "POST") {
          const created = await admins.createAdministrator({ username: body.username, password: body.password, role: body.role }, actor);
          await advanced.audit("administrator.created", null, null, "administrator", created.username, actor, { role: created.role });
          return ok({ administrator: created }, 201);
        }
        if (second === "me" && third === "password" && method === "POST") {
          await admins.rotatePassword(actor, body.currentPassword, body.newPassword);
          await advanced.audit("administrator.password_rotated", null, null, "administrator", actor, actor, {});
          return ok({ rotated: true, note: "Other sessions stay valid until they expire. Sign out other sessions from Administrative Sessions if needed." });
        }
        if (second === "me" && third === "mfa" && fourth === "begin" && method === "POST") return ok(await admins.beginMfaSetup(actor, body.password));
        if (second === "me" && third === "mfa" && fourth === "confirm" && method === "POST") {
          const view = await admins.confirmMfa(actor, body.code);
          await advanced.audit("administrator.mfa_enabled", null, null, "administrator", actor, actor, {});
          return ok({ administrator: view });
        }
        if (second === "me" && third === "mfa" && fourth === "disable" && method === "POST") {
          const view = await admins.disableMfa(actor, body.code, body.password);
          await advanced.audit("administrator.mfa_disabled", null, null, "administrator", actor, actor, {});
          return ok({ administrator: view });
        }
        if (second && third === "role" && method === "POST") {
          const view = await admins.updateRole(second, body.role, actor);
          await advanced.audit("administrator.role_updated", null, null, "administrator", second, actor, { role: view.role });
          return ok({ administrator: view });
        }
        if (second && !third && method === "DELETE") {
          await admins.deleteAdministrator(second, actor);
          await advanced.audit("administrator.deleted", null, null, "administrator", second, actor, {});
          return ok({ deleted: true });
        }
        throw new NotFoundError("Unknown administrator endpoint.");
      }
      case "admin-sessions": {
        if (method === "GET") {
          const now = Date.now();
          const sessions = (await core.adminSessions.list())
            .filter((item) => new Date(item.record.expiresAt).getTime() > now)
            .map((item) => ({
              key: item.key,
              username: item.record.username,
              role: item.record.role ?? null,
              mfaVerified: item.record.mfaVerified ?? false,
              createdAt: item.record.createdAt,
              expiresAt: item.record.expiresAt,
              lastSeenAt: item.record.lastSeenAt ?? null,
              current: item.key === crypto.createHash("sha256").update(admin.sessionId).digest("hex"),
            }))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          return ok({ sessions });
        }
        if (method === "DELETE" || method === "POST") {
          const key = textField(body, "key", 64, 64);
          if (!/^[a-f0-9]{64}$/.test(key)) throw new ValidationError("key must be a session key from the session list.");
          await core.adminSessions.deleteByKey(key);
          await advanced.audit("administrator.session_revoked", null, null, "admin-session", key.slice(0, 12), actor, {});
          return ok({ revoked: true });
        }
        throw new NotFoundError("Unknown administrative session endpoint.");
      }
      case "scheduler": {
        if (second === "run" && method === "POST") {
          const applicationId = typeof body.applicationId === "string" && body.applicationId ? body.applicationId : null;
          const environment = typeof body.environment === "string" && body.environment ? requireEnv(body.environment) : null;
          const result = await advanced.runDueSchedules(actor, { applicationId, environment });
          return ok(result);
        }
        throw new NotFoundError("Unknown scheduler endpoint.");
      }
      case "applications": {
        if (!second && method === "GET") return ok({ applications: await core.applications.list() });
        if (second) {
          const app = await core.applications.require(second);
          return ok({ application: app });
        }
        throw new NotFoundError("Unknown applications endpoint.");
      }
      default:
        throw new NotFoundError("Unknown system administrative endpoint.");
    }
  } catch (error) {
    return handleApiError(error);
  }
}

