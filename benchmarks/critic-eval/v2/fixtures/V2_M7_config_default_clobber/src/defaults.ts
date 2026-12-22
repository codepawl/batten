import type { AppConfig } from "./types";

export const DEFAULT_CONFIG: AppConfig = {
  server: {
    host: "127.0.0.1",
    port: 4710,
    tls: false,
  },
  security: {
    allowShell: true,
    maxRetries: 3,
  },
  logging: {
    level: "info",
  },
};
