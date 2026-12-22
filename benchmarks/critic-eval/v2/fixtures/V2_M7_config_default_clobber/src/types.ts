export interface AppConfig {
  server: {
    host: string;
    port: number;
    tls: boolean;
  };
  security: {
    allowShell: boolean;
    maxRetries: number;
  };
  logging: {
    level: "debug" | "info" | "warn" | "error";
  };
}

export type PartialAppConfig = {
  server?: Partial<AppConfig["server"]>;
  security?: Partial<AppConfig["security"]>;
  logging?: Partial<AppConfig["logging"]>;
};
