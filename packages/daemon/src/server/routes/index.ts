import { isAllowedOrigin } from "../../auth";
import { applyCorsHeaders, jsonResponse, serveStaticAsset } from "../http-utils";
import type {
  DaemonContext,
  RouteHandler,
  RouteRequestContext,
  WsConnectionData,
} from "../types";
import { handleAuditRoutes } from "./audit";
import { handleNetworkRoutes, handlePublicAuthRoutes } from "./auth-network";
import { handleFsRoutes } from "./fs";
import { handleGitTimeTravelRoutes } from "./git-timetravel";
import { handleGoalsSwarmsRoutes } from "./goals-swarms";
import { handleMcpRoutes } from "./mcp";
import { handleMemoryLearningSkillsRoutes } from "./memory-learning-skills";
import { handleMemoryPackImportRoutes } from "./memory-pack-import";
import { handlePermissionsJudgeRoutes } from "./permissions-judge";
import { handleProjectsActivityRoutes } from "./projects-activity";
import { handleSettingsProvidersRoutes } from "./settings-providers";
import { handleThreadsActionRoutes } from "./threads-actions";
import { handleThreadsWorkspaceRoutes } from "./threads-workspace";
import { handleTurnsCompactionRoutes } from "./turns-compaction";

const PROTECTED_ROUTE_HANDLERS: readonly RouteHandler[] = [
  handleNetworkRoutes,
  handleSettingsProvidersRoutes,
  handleMcpRoutes,
  handlePermissionsJudgeRoutes,
  handleMemoryLearningSkillsRoutes,
  handleMemoryPackImportRoutes,
  handleProjectsActivityRoutes,
  handleFsRoutes,
  handleThreadsWorkspaceRoutes,
  handleThreadsActionRoutes,
  handleTurnsCompactionRoutes,
  handleGitTimeTravelRoutes,
  handleGoalsSwarmsRoutes,
  handleAuditRoutes,
];

export function createHttpRequestHandler(ctx: DaemonContext) {
  return async (
    request: Request,
    bunServer: Bun.Server<WsConnectionData>,
  ): Promise<Response | undefined> => {
    const { config, state, services } = ctx;
    const requestUrl = new URL(request.url);
    const pathname = requestUrl.pathname;
    const originHeader = request.headers.get("origin");
    const requestOrigin = requestUrl.origin;

    if (
      !isAllowedOrigin(
        originHeader,
        config.explicitAllowedOrigins,
        state.activePort,
        requestOrigin,
        state.lanRuntimeEnabled,
      )
    ) {
      return jsonResponse({ error: "origin_not_allowed" }, 403);
    }

    if (request.method === "OPTIONS") {
      const preflightHeaders = new Headers();
      applyCorsHeaders(preflightHeaders, originHeader);
      return new Response(null, { status: 204, headers: preflightHeaders });
    }

    const reply = (
      body: unknown,
      status = 200,
      headers?: Record<string, string>,
    ): Response => jsonResponse(body, status, headers, originHeader);

    if (
      config.staticDir &&
      request.method === "GET" &&
      !pathname.startsWith("/api/") &&
      pathname !== "/ws"
    ) {
      const staticResponse = serveStaticAsset(config.staticDir, pathname);
      if (staticResponse) {
        return staticResponse;
      }
    }

    const routeReq: RouteRequestContext = {
      request,
      bunServer,
      requestUrl,
      pathname,
      originHeader,
      requestOrigin,
      reply,
    };

    const publicResponse = await handlePublicAuthRoutes(ctx, routeReq);
    if (publicResponse !== undefined || pathname === "/ws") {
      return publicResponse;
    }

    if (!services.auth.hasValidSession(request)) {
      return reply({ error: "unauthorized" }, 401);
    }

    for (const handler of PROTECTED_ROUTE_HANDLERS) {
      const response = await handler(ctx, routeReq);
      if (response !== undefined) {
        return response;
      }
    }

    return reply({ error: "not_found" }, 404);
  };
}
