export interface AuthToken {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
}

export interface TokenRefreshClient {
  refresh(refreshToken: string): Promise<AuthToken>;
}
