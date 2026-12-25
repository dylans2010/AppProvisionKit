import { NextResponse } from "next/server";
import { STORAGE_NAMESPACE } from "@/lib/env";
import { requireAdminRoute } from "@/lib/server/admin-route";
import { handleApiError } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { service, admin, config } = await requireAdminRoute(request);
    return NextResponse.json({
      username: admin.username,
      config: {
        serverUrl: config.serverURL,
        signingKeyId: config.signingKeyId,
        signingPublicKey: config.signingPublicKey,
        additionalPublicKeys: config.additionalPublicKeys,
        storageConfigured: Boolean(config.blobToken),
        storageNamespace: STORAGE_NAMESPACE,
      },
      adminSessionTtlSeconds: 8 * 60 * 60,
      serverTime: new Date().toISOString(),
      limitations: [
        "Vercel Blob is object storage, not a transactional database. Redemption limits use ETag conditional writes on the code record; if session creation fails after a redemption claim, the slot is not rolled back and fails closed.",
        "Rate limits use conditional writes on per-key records. They are enforced across server instances that share the same Blob store, but expired rate-limit records are overwritten only when the key is used again.",
        "Login rate limiting is per client IP address as reported by the hosting proxy.",
        "Offline devices cannot learn about a revocation until they reach the server again.",
        "Client-side enforcement can be bypassed in a modified application binary. Protect sensitive backend resources on the server.",
      ],
      storageHealth: await service.storageHealth(),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
