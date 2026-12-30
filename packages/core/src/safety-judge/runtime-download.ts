import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { ActiveDownloadState } from "./types";

const LLAMA_RELEASES_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=5";

export function findFileRecursive(rootDirectory: string, targetNameLower: string, maxDepth = 4): string | null {
  if (!existsSync(rootDirectory) || maxDepth < 0) {
    return null;
  }
  let entries;
  try {
    entries = readdirSync(rootDirectory, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const fullPath = join(rootDirectory, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === targetNameLower) {
      return fullPath;
    }
    if (entry.isDirectory()) {
      const nested = findFileRecursive(fullPath, targetNameLower, maxDepth - 1);
      if (nested) {
        return nested;
      }
    }
  }
  return null;
}

export function matchLlamaAssetPattern(platform: NodeJS.Platform, arch: string): RegExp | null {
  if (platform === "win32" && arch === "x64") {
    return /win-cpu-x64\.zip$/i;
  }
  if (platform === "darwin" && arch === "arm64") {
    return /macos-arm64\.tar\.gz$/i;
  }
  if (platform === "darwin" && arch === "x64") {
    return /macos-x64\.tar\.gz$/i;
  }
  if (platform === "linux" && arch === "x64") {
    return /ubuntu-x64\.tar\.gz$/i;
  }
  return null;
}

export async function streamUrlToFile(
  fetchImpl: typeof fetch,
  url: string,
  destinationPath: string,
  signal: AbortSignal,
  fallbackTotalBytes: number,
  onProgress: (downloaded: number, total: number) => void,
): Promise<void> {
  const response = await fetchImpl(url, { signal, redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${response.status})`);
  }
  const contentLengthHeader = response.headers.get("content-length");
  const parsedLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
  const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : fallbackTotalBytes;
  const partPath = `${destinationPath}.part`;
  const writer = Bun.file(partPath).writer();
  let downloaded = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      if (signal.aborted) {
        throw new Error("Download cancelled");
      }
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        writer.write(value);
        downloaded += value.byteLength;
        onProgress(downloaded, totalBytes);
      }
    }
    await writer.end();
    if (existsSync(destinationPath)) {
      rmSync(destinationPath, { force: true });
    }
    renameSync(partPath, destinationPath);
  } catch (error) {
    try {
      await writer.end();
    } catch {
      // Ignore cleanup error.
    }
    if (existsSync(partPath)) {
      try {
        unlinkSync(partPath);
      } catch {
        // Ignore cleanup error.
      }
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function getServerExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "llama-server.exe" : "llama-server";
}

export function allocateLoopbackPort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("ok"),
  });
  const allocatedPort = probe.port ?? 0;
  probe.stop(true);
  if (allocatedPort <= 0) {
    throw new Error("Failed to allocate local port for safety judge");
  }
  return allocatedPort;
}

export async function provisionLlamaRuntimeBinary(input: {
  runtimeDirectory: string;
  fetchImpl: typeof fetch;
  downloadState: ActiveDownloadState;
  runtimeProvisionerOverride?: (
    onProgress: (downloaded: number, total: number) => void,
    signal: AbortSignal,
  ) => Promise<string>;
}): Promise<string> {
  const { runtimeDirectory, fetchImpl, downloadState, runtimeProvisionerOverride } = input;
  if (runtimeProvisionerOverride) {
    downloadState.state = "downloading_runtime";
    downloadState.downloadedBytes = 0;
    downloadState.totalBytes = 25_000_000;
    return await runtimeProvisionerOverride((downloaded, total) => {
      downloadState.downloadedBytes = downloaded;
      downloadState.totalBytes = total;
    }, downloadState.abortController.signal);
  }

  const pattern = matchLlamaAssetPattern(process.platform, process.arch);
  if (!pattern) {
    throw new Error(`Auto-install for llama-server is not configured for ${process.platform}/${process.arch}.`);
  }

  downloadState.state = "downloading_runtime";
  downloadState.downloadedBytes = 0;
  downloadState.totalBytes = 25_000_000;

  const releaseResponse = await fetchImpl(LLAMA_RELEASES_API, {
    signal: downloadState.abortController.signal,
    headers: { accept: "application/vnd.github+json" },
  });
  if (!releaseResponse.ok) {
    throw new Error(`Failed to fetch llama.cpp releases (${releaseResponse.status}).`);
  }
  const releases = (await releaseResponse.json()) as Array<{
    tag_name?: string;
    assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
  }>;

  let chosenAsset: { name: string; url: string; size: number } | null = null;
  for (const release of releases) {
    if (!release.tag_name || !/^b\d+/.test(release.tag_name)) {
      continue;
    }
    const match = (release.assets ?? []).find(
      (asset) => asset.name && asset.browser_download_url && pattern.test(asset.name),
    );
    if (match?.name && match.browser_download_url) {
      chosenAsset = {
        name: match.name,
        url: match.browser_download_url,
        size: match.size ?? 25_000_000,
      };
      break;
    }
  }
  if (!chosenAsset) {
    throw new Error(`No prebuilt llama.cpp archive found for ${process.platform}/${process.arch}.`);
  }

  mkdirSync(runtimeDirectory, { recursive: true });
  const archivePath = join(runtimeDirectory, chosenAsset.name);
  await streamUrlToFile(
    fetchImpl,
    chosenAsset.url,
    archivePath,
    downloadState.abortController.signal,
    chosenAsset.size,
    (downloaded, total) => {
      downloadState.downloadedBytes = downloaded;
      downloadState.totalBytes = total;
    },
  );

  const extractCmd = chosenAsset.name.endsWith(".zip")
    ? [
        "powershell.exe",
        "-NoProfile",
        "-Command",
        `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${runtimeDirectory.replace(/'/g, "''")}' -Force`,
      ]
    : ["tar", "-xzf", archivePath, "-C", runtimeDirectory];
  const extractProc = Bun.spawn(extractCmd, { stdout: "pipe", stderr: "pipe" });
  const [extractOut, extractErr, extractCode] = await Promise.all([
    new Response(extractProc.stdout).text(),
    new Response(extractProc.stderr).text(),
    extractProc.exited,
  ]);
  if (extractCode !== 0) {
    const label = chosenAsset.name.endsWith(".zip") ? "zip" : "archive";
    throw new Error(`Failed to extract llama.cpp ${label}: ${(extractErr || extractOut || "").trim()}`);
  }

  try {
    unlinkSync(archivePath);
  } catch {
    // Non-fatal archive cleanup.
  }

  const binaryPath = findFileRecursive(
    runtimeDirectory,
    getServerExecutableName().toLowerCase(),
  );
  if (!binaryPath) {
    throw new Error("Downloaded llama.cpp archive did not contain llama-server binary.");
  }
  if (process.platform !== "win32") {
    try {
      chmodSync(binaryPath, 0o755);
    } catch {
      // Non-fatal chmod failure.
    }
  }
  return binaryPath;
}
