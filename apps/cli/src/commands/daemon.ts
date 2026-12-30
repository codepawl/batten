import { join, resolve } from "node:path";
import { startBattenDaemon } from "@batten/daemon";
import {
  hasHelpFlag,
  readFlagValue,
  resolveDataDirFromArgs,
} from "../cli/flags";
import { printSubcommandHelp, SUBCOMMAND_HELP } from "../cli/help";

export async function runUpCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("up");
    return;
  }
  const port = Number(readFlagValue(args, "--port") ?? "4710");
  const lanMode = args.includes("--lan");
  const bindHost =
    readFlagValue(args, "--bind") ?? (lanMode ? "0.0.0.0" : "127.0.0.1");
  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    console.error(dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const dataDirectory = dataDirRes.dataDirectory;
  const noOpen = args.includes("--no-open");
  const explicitStaticDir = readFlagValue(args, "--static-dir");
  const webDistDir = explicitStaticDir
    ? resolve(explicitStaticDir)
    : join(import.meta.dir, "../../../web/dist");
  const daemon = startBattenDaemon({
    port: Number.isFinite(port) && port > 0 ? port : 4710,
    hostname: bindHost,
    allowLanOrigins: lanMode,
    dataDirectory,
    staticDir: webDistDir,
  });
  const displayHost = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost;
  const bootstrapUrl = `http://${displayHost}:${daemon.port}/#token=${daemon.token}`;
  console.log(`batten web UI: ${bootstrapUrl}`);
  console.log(`batten daemon: ${daemon.url}`);
  if (lanMode) {
    console.log(
      "LAN/Tailscale pairing enabled. Open Settings > Remote access to generate a 2-minute QR pairing code.",
    );
  }
  if (!noOpen) {
    if (process.platform === "win32") {
      Bun.spawn(["cmd.exe", "/c", "start", "", bootstrapUrl], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
    } else if (process.platform === "darwin") {
      Bun.spawn(["open", bootstrapUrl], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
    } else {
      Bun.spawn(["xdg-open", bootstrapUrl], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
    }
  }
  const shutdown = async () => {
    await daemon.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  await new Promise(() => {});
}

export async function runDaemonCommand(args: string[]): Promise<void> {
  const subcommand = args[0];
  if (subcommand === "start") {
    const startArgs = args.slice(1);
    if (hasHelpFlag(startArgs)) {
      printSubcommandHelp("daemon start");
      return;
    }
    const portText = readFlagValue(startArgs, "--port");
    const port = portText ? Number(portText) : 4710;
    const hostname = readFlagValue(startArgs, "--bind") ?? "127.0.0.1";
    const dataDirRes = resolveDataDirFromArgs(startArgs);
    if (!dataDirRes.ok) {
      console.error(dataDirRes.error);
      process.exitCode = 2;
      return;
    }
    const dataDirectory = dataDirRes.dataDirectory;

    const daemon = startBattenDaemon({
      port,
      hostname,
      dataDirectory,
    });
    console.log(`batten daemon listening on ${daemon.url}`);
    console.log(`token file: ${join(dataDirectory, "daemon.token")}`);

    const shutdown = async (): Promise<void> => {
      await daemon.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }
  if (hasHelpFlag(args)) {
    printSubcommandHelp("daemon");
    return;
  }
  console.error(SUBCOMMAND_HELP["daemon start"]);
  process.exitCode = 2;
}
