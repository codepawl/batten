import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDirectory, "..");
const repoRoot = resolve(desktopRoot, "../..");
const resourcesRoot = join(desktopRoot, "resources");
const webDistDir = join(repoRoot, "apps", "web", "dist");
const templatesDir = join(repoRoot, "templates");
const cliEntry = join(repoRoot, "apps", "cli", "src", "main.ts");
const executableSuffix = process.platform === "win32" ? ".exe" : "";
const guardBinarySource = join(
  repoRoot,
  "native",
  "batten-exec",
  "target",
  "release",
  `batten-exec${executableSuffix}`,
);

if (!existsSync(join(webDistDir, "index.html"))) {
  throw new Error(
    `Missing built web assets at ${webDistDir}. Run 'bun run web:build' first.`,
  );
}

rmSync(resourcesRoot, { recursive: true, force: true });
mkdirSync(join(resourcesRoot, "bin"), { recursive: true });

cpSync(webDistDir, join(resourcesRoot, "web"), { recursive: true });
cpSync(templatesDir, join(resourcesRoot, "templates"), { recursive: true });

if (existsSync(guardBinarySource)) {
  cpSync(
    guardBinarySource,
    join(resourcesRoot, "bin", `batten-exec${executableSuffix}`),
  );
  console.log(`[prepare-resources] copied batten-exec${executableSuffix}`);
} else {
  console.warn(
    `[prepare-resources] guard binary not found at ${guardBinarySource}; continuing without bundled guard`,
  );
}

const cliOutput = join(resourcesRoot, "bin", `batten-cli${executableSuffix}`);
console.log(`[prepare-resources] compiling standalone CLI -> ${cliOutput}`);
const compileResult = spawnSync(
  "bun",
  ["build", cliEntry, "--compile", "--outfile", cliOutput],
  {
    cwd: repoRoot,
    stdio: "inherit",
  },
);
if (compileResult.status !== 0) {
  throw new Error(`Failed to compile batten-cli (exit ${compileResult.status ?? "unknown"})`);
}

const verifyResult = spawnSync(cliOutput, ["--help"], {
  encoding: "utf8",
});
if (verifyResult.status !== 0) {
  throw new Error(
    `Compiled batten-cli failed --help check (exit ${verifyResult.status ?? "unknown"}): ${verifyResult.stderr}`,
  );
}
console.log("[prepare-resources] verified compiled batten-cli --help OK");
