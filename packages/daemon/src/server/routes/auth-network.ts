import { AppSettingsSchema } from "@batten/protocol";
import { saveAppSettings } from "../helpers/settings-store";
import { isLoopbackAddress, parseJsonBody, parseOptionalJsonBody } from "../http-utils";
import {
  AuthSessionBodySchema,
  PairCodeBodySchema,
  RemoteAccessBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handlePublicAuthRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, bunServer, requestUrl, pathname, reply } = req;

  if (pathname === "/api/health" && request.method === "GET") {
    if (!services.auth.hasValidSession(request)) {
      return reply({
        ok: true,
        version: "0.1.0",
        authRequired: true,
      });
    }
    const providerSnapshot = ops.loadProviderSnapshot();
    const activeTurnThreadIds = Array.from(
      new Set(
        Array.from(state.activeTurns)
          .map((scopeKey) => scopeKey.split(":")[0] ?? "")
          .filter(Boolean),
      ),
    );
    return reply({
      ok: true,
      version: "0.1.0",
      authRequired: false,
      buildId: config.buildId,
      guardAvailable: services.guardClient.isAvailable(),
      providersCount: providerSnapshot.statuses.length,
      drivers: services.driverRegistry.listKinds(),
      defaultScratchDirectory: config.defaultScratchDirectory,
      activeTurnThreadIds,
    });
  }

  if (pathname === "/api/auth/session" && request.method === "POST") {
    const authorization = request.headers.get("authorization");
    let candidateToken: string | null = null;
    if (authorization && authorization.toLowerCase().startsWith("bearer ")) {
      candidateToken = authorization.slice(7).trim();
    } else {
      const bodyResult = await parseOptionalJsonBody(request, AuthSessionBodySchema);
      if (!bodyResult.ok) {
        return reply(
          {
            error: bodyResult.error.startsWith("invalid_json")
              ? "invalid_json"
              : bodyResult.error,
          },
          400,
        );
      }
      candidateToken = bodyResult.data.token ?? null;
    }
    if (!services.auth.verifyMasterToken(candidateToken)) {
      return reply({ error: "invalid_token" }, 401);
    }
    const session = services.auth.createSession();
    return reply({ ok: true }, 200, { "set-cookie": session.cookieHeader });
  }

  if (pathname === "/api/auth/pair" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, PairCodeBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    if (!services.auth.consumePairingCode(bodyResult.data.code)) {
      return reply({ error: "invalid_or_expired_pairing_code" }, 401);
    }
    const session = services.auth.createSession();
    return reply({ ok: true }, 200, { "set-cookie": session.cookieHeader });
  }

  if (pathname === "/ws" && request.method === "GET") {
    const ticket = requestUrl.searchParams.get("ticket");
    if (!services.auth.consumeWsTicket(ticket)) {
      return reply({ error: "invalid_ws_ticket" }, 401);
    }
    const upgraded = bunServer.upgrade(request, {
      data: { connectedAt: new Date().toISOString() },
    });
    if (upgraded) {
      return undefined;
    }
    return reply({ error: "websocket_upgrade_failed" }, 400);
  }

  return undefined;
}

export async function handleNetworkRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/auth/ws-ticket" && request.method === "POST") {
    return reply(services.auth.issueWsTicket());
  }

  if (pathname === "/api/network/status" && request.method === "GET") {
    return reply(ops.buildNetworkStatusPayload());
  }

  if (pathname === "/api/network/remote-access" && request.method === "POST") {
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply(
        {
          error: "local_host_only",
          message: "Remote access can only be toggled from this machine.",
        },
        403,
      );
    }
    const bodyResult = await parseJsonBody(request, RemoteAccessBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    if (config.lanForcedByCli && !bodyResult.data.enabled) {
      return reply(
        {
          error: "managed_by_cli",
          message: "Remote access was enabled by the --lan startup flag.",
        },
        409,
      );
    }
    const result = ops.syncLanListeners(bodyResult.data.enabled);
    if (bodyResult.data.enabled && !result.enabled) {
      return reply(
        {
          error: "no_lan_interface",
          message: "No local Wi-Fi or Tailscale network interface is available right now.",
        },
        400,
      );
    }
    state.currentSettings = AppSettingsSchema.parse({
      ...state.currentSettings,
      remoteAccessEnabled: result.enabled,
    });
    saveAppSettings(config.settingsPath, state.currentSettings);
    ops.broadcast({ type: "settings_updated", settings: state.currentSettings });
    return reply({
      ...ops.buildNetworkStatusPayload(),
      settings: state.currentSettings,
    });
  }

  if (pathname === "/api/auth/pairing-code" && request.method === "POST") {
    if (!state.lanRuntimeEnabled) {
      return reply(
        {
          error: "lan_disabled",
          message:
            "Enable Remote access in Settings or start with --lan to enable remote pairing codes.",
        },
        400,
      );
    }
    const createdCode = services.auth.createPairingCode();
    const statusPayload = ops.buildNetworkStatusPayload();
    const urls = statusPayload.urls.map(
      (base) => `${base}/?pair=${encodeURIComponent(createdCode.code)}`,
    );
    return reply({
      code: createdCode.code,
      expiresAt: createdCode.expiresAt,
      urls,
    });
  }

  return undefined;
}
