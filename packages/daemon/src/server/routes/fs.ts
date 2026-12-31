import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import {
  BINARY_FILE_EXTS,
  buildFileReadPayload,
  IMAGE_MIME_BY_EXT,
  isPathWithinDirectory,
  readBoundedPrefix,
  resolveLocalFileTarget,
  spawnRevealOrOpenFile,
} from "../helpers/file-reader";
import {
  inspectProjectDirectory,
  listInstalledSkills,
  listWorkspaceEntries,
  spawnDetachedExternal,
} from "../helpers/project-fs";
import {
  isLoopbackAddress,
  MAX_ATTACHMENT_BYTES,
  parseJsonBody,
  parseOptionalJsonBody,
} from "../http-utils";
import {
  OpenFolderBodySchema,
  PickFolderBodySchema,
  RevealFileBodySchema,
  StageAttachmentBodySchema,
  WriteFileBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleFsRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  const threadFileReadMatch = /^\/api\/threads\/([^/]+)\/file$/.exec(pathname);
  if (threadFileReadMatch && request.method === "GET") {
    const threadId = decodeURIComponent(threadFileReadMatch[1] ?? "");
    const thread = services.store.getThread(threadId);
    if (!thread) {
      return reply({ error: "thread_not_found" }, 404);
    }
    const rawPath = (requestUrl.searchParams.get("path") ?? "").trim();
    if (rawPath.length === 0) {
      return reply({ error: "missing_path" }, 400);
    }
    const workspaceRoot = realpathSync(resolve(thread.workingDirectory));
    const candidatePath = resolve(workspaceRoot, rawPath);
    if (!existsSync(candidatePath)) {
      return reply({ error: "file_not_found" }, 404);
    }
    const resolvedFile = realpathSync(candidatePath);
    const rel = relative(workspaceRoot, resolvedFile);
    if (rel.startsWith("..") || rel.includes("..\\") || rel.includes("../")) {
      return reply({ error: "path_outside_workspace" }, 403);
    }
    const stats = statSync(resolvedFile);
    if (!stats.isFile()) {
      return reply({ error: "not_a_file" }, 400);
    }
    return reply(buildFileReadPayload(resolvedFile, rel.replaceAll("\\", "/")));
  }

  if (pathname === "/api/fs/pick-folder" && request.method === "POST") {
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply({ error: "local_host_only" }, 403);
    }
    const bodyResult = await parseOptionalJsonBody(request, PickFolderBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const initialDirectory = bodyResult.data.initialDirectory;
    try {
      const picked = await ops.pickFolder(initialDirectory);
      if (!picked) {
        return reply({ cancelled: true, path: null });
      }
      return reply({ cancelled: false, path: picked });
    } catch (pickError) {
      return reply(
        { error: pickError instanceof Error ? pickError.message : String(pickError) },
        500,
      );
    }
  }

  if (pathname === "/api/fs/entries" && request.method === "GET") {
    const directory = requestUrl.searchParams.get("directory") ?? "";
    if (!directory.trim()) {
      return reply({ error: "missing_directory" }, 400);
    }
    const query = requestUrl.searchParams.get("q") ?? "";
    return reply({ entries: listWorkspaceEntries(directory, query) });
  }

  if (pathname === "/api/skills" && request.method === "GET") {
    const directory = requestUrl.searchParams.get("directory") ?? undefined;
    return reply({ skills: listInstalledSkills(directory) });
  }

  if (pathname === "/api/fs/stage-attachment" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, StageAttachmentBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    let decodedBuffer: Buffer;
    try {
      decodedBuffer = Buffer.from(bodyResult.data.dataBase64, "base64");
    } catch {
      return reply({ error: "invalid_base64" }, 400);
    }
    if (decodedBuffer.byteLength > MAX_ATTACHMENT_BYTES) {
      return reply({ error: "attachment_too_large" }, 413);
    }
    const sanitizedName =
      bodyResult.data.name
        .replace(/[^a-zA-Z0-9._-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 120) || "attachment";
    const attachmentsDirectory = join(config.dataDirectory, "attachments");
    mkdirSync(attachmentsDirectory, { recursive: true });
    const stagedFileName = `${randomUUID().slice(0, 8)}-${sanitizedName}`;
    const stagedPath = join(attachmentsDirectory, stagedFileName);
    writeFileSync(stagedPath, decodedBuffer);
    return reply(
      {
        path: stagedPath,
        fileName: stagedFileName,
        name: bodyResult.data.name,
        mimeType: bodyResult.data.mimeType,
        sizeBytes: decodedBuffer.byteLength,
      },
      201,
    );
  }

  if (pathname === "/api/fs/attachment" && request.method === "GET") {
    const rawName = requestUrl.searchParams.get("name") ?? "";
    const safeName = basename(rawName);
    if (!rawName || safeName !== rawName || rawName === "." || rawName === "..") {
      return reply({ error: "invalid_attachment_name" }, 400);
    }
    const attachmentsDirectory = resolve(join(config.dataDirectory, "attachments"));
    const targetPath = resolve(join(attachmentsDirectory, safeName));
    const relativePath = relative(attachmentsDirectory, targetPath);
    if (
      !relativePath ||
      relativePath.startsWith("..") ||
      !existsSync(targetPath) ||
      !statSync(targetPath).isFile()
    ) {
      return reply({ error: "attachment_not_found" }, 404);
    }
    const extension = extname(safeName).toLowerCase();
    const mimeByExtension: Record<string, string> = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".gif": "image/gif",
      ".bmp": "image/bmp",
      ".avif": "image/avif",
    };
    const contentType = mimeByExtension[extension] ?? "application/octet-stream";
    const fileBytes = readFileSync(targetPath);
    return new Response(fileBytes, {
      status: 200,
      headers: {
        "content-type": contentType,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (pathname === "/api/fs/inspect-project" && request.method === "GET") {
    const directory = requestUrl.searchParams.get("directory") ?? "";
    if (!directory.trim()) {
      return reply({ error: "missing_directory" }, 400);
    }
    return reply(inspectProjectDirectory(directory));
  }

  if (pathname === "/api/fs/open-folder" && request.method === "POST") {
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply({ error: "local_host_only" }, 403);
    }
    const bodyResult = await parseJsonBody(request, OpenFolderBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const targetDirectory = resolve(bodyResult.data.directory);
    if (!existsSync(targetDirectory) || !statSync(targetDirectory).isDirectory()) {
      return reply({ error: "directory_not_found" }, 404);
    }
    try {
      spawnDetachedExternal("folder", targetDirectory);
      return reply({ ok: true, directory: targetDirectory });
    } catch (openError) {
      return reply(
        { error: openError instanceof Error ? openError.message : String(openError) },
        500,
      );
    }
  }

  if (pathname === "/api/fs/read-file" && request.method === "GET") {
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply({ error: "local_host_only" }, 403);
    }
    const rawPath = (requestUrl.searchParams.get("path") ?? "").trim();
    if (!rawPath) {
      return reply({ error: "missing_path" }, 400);
    }
    const threadId = (requestUrl.searchParams.get("threadId") ?? "").trim();
    const thread = threadId ? services.store.getThread(threadId) : undefined;
    const resolved = resolveLocalFileTarget(rawPath, thread?.workingDirectory ?? null);
    if (!resolved) {
      return reply({ error: "file_not_found" }, 404);
    }
    let stats;
    try {
      stats = statSync(resolved.resolvedPath);
    } catch {
      return reply({ error: "file_not_found" }, 404);
    }
    if (!stats.isFile()) {
      return reply({ error: "not_a_file", isDirectory: stats.isDirectory() }, 400);
    }
    return reply(buildFileReadPayload(resolved.resolvedPath, resolved.displayPath));
  }

  if (pathname === "/api/fs/write-file" && request.method === "POST") {
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply({ error: "local_host_only" }, 403);
    }
    const bodyResult = await parseJsonBody(request, WriteFileBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const thread = bodyResult.data.threadId
      ? services.store.getThread(bodyResult.data.threadId)
      : undefined;
    if (!thread?.workingDirectory) {
      return reply({ error: "outside_workspace" }, 403);
    }
    const resolved = resolveLocalFileTarget(bodyResult.data.path, thread.workingDirectory);
    if (!resolved) {
      return reply({ error: "file_not_found" }, 404);
    }
    if (!isPathWithinDirectory(resolved.resolvedPath, thread.workingDirectory)) {
      return reply({ error: "outside_workspace" }, 403);
    }
    let stats;
    try {
      stats = statSync(resolved.resolvedPath);
    } catch {
      return reply({ error: "file_not_found" }, 404);
    }
    if (!stats.isFile()) {
      return reply({ error: "not_a_file", isDirectory: stats.isDirectory() }, 400);
    }
    const ext = extname(resolved.resolvedPath).toLowerCase();
    if (IMAGE_MIME_BY_EXT[ext] || BINARY_FILE_EXTS.has(ext)) {
      return reply({ error: "binary_file_not_editable" }, 415);
    }
    const probeBytes = readBoundedPrefix(resolved.resolvedPath, stats.size, 8192);
    if (probeBytes.includes(0)) {
      return reply({ error: "binary_file_not_editable" }, 415);
    }
    const currentMtimeMs = Math.round(stats.mtimeMs);
    if (
      typeof bodyResult.data.expectedMtimeMs === "number" &&
      !bodyResult.data.force &&
      Math.abs(currentMtimeMs - Math.round(bodyResult.data.expectedMtimeMs)) > 50
    ) {
      return reply(
        { error: "file_modified_on_disk", currentMtimeMs },
        409,
      );
    }
    try {
      writeFileSync(resolved.resolvedPath, bodyResult.data.content, "utf8");
    } catch (writeError) {
      return reply(
        { error: writeError instanceof Error ? writeError.message : String(writeError) },
        500,
      );
    }
    ops.broadcast({ type: "workspace_updated", threadId: thread.id });
    return reply(buildFileReadPayload(resolved.resolvedPath, resolved.displayPath));
  }

  if (pathname === "/api/fs/raw-file" && request.method === "GET") {
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply({ error: "local_host_only" }, 403);
    }
    const rawPath = (requestUrl.searchParams.get("path") ?? "").trim();
    if (!rawPath) {
      return reply({ error: "missing_path" }, 400);
    }
    const threadId = (requestUrl.searchParams.get("threadId") ?? "").trim();
    const thread = threadId ? services.store.getThread(threadId) : undefined;
    const resolved = resolveLocalFileTarget(rawPath, thread?.workingDirectory ?? null);
    if (!resolved) {
      return reply({ error: "file_not_found" }, 404);
    }
    let stats;
    try {
      stats = statSync(resolved.resolvedPath);
    } catch {
      return reply({ error: "file_not_found" }, 404);
    }
    if (!stats.isFile()) {
      return reply({ error: "not_a_file" }, 400);
    }
    const ext = extname(resolved.resolvedPath).toLowerCase();
    const mimeType = IMAGE_MIME_BY_EXT[ext];
    if (!mimeType) {
      return reply({ error: "unsupported_media_type" }, 415);
    }
    const bytes = readFileSync(resolved.resolvedPath);
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": mimeType,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": "no-store",
      },
    });
  }

  if (pathname === "/api/fs/reveal-file" && request.method === "POST") {
    if (!isLoopbackAddress(requestUrl.hostname)) {
      return reply({ error: "local_host_only" }, 403);
    }
    const bodyResult = await parseJsonBody(request, RevealFileBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const thread = bodyResult.data.threadId
      ? services.store.getThread(bodyResult.data.threadId)
      : undefined;
    const resolved = resolveLocalFileTarget(
      bodyResult.data.path,
      thread?.workingDirectory ?? null,
    );
    if (!resolved) {
      return reply({ error: "file_not_found" }, 404);
    }
    const action = bodyResult.data.action ?? "reveal";
    try {
      spawnRevealOrOpenFile(resolved.resolvedPath, action);
      return reply({ ok: true, path: resolved.resolvedPath, action });
    } catch (revealError) {
      return reply(
        { error: revealError instanceof Error ? revealError.message : String(revealError) },
        500,
      );
    }
  }

  return undefined;
}
