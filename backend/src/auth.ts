/** Single-user auth: a valid Firebase ID token whose UID is the owner's. */
import type { Auth } from "firebase-admin/auth";
import type { Config } from "./config.js";
import { OAuth2Client } from "google-auth-library";

export class AuthError extends Error {
  constructor(message: string, readonly status: 401 | 403 = 401) {
    super(message);
  }
}

export type Verifier = (idToken: string | undefined) => Promise<string>;

/**
 * Tokens are checked for signature, expiry (1 hour), project and issuer. Revocation is not checked:
 * that costs an extra Auth API call per request, and for one user a stolen token expires within the hour.
 */
export function makeVerifier(cfg: Config, auth: () => Auth, onError?: (code: string) => void): Verifier {
  return async (idToken) => {
    if (cfg.devBypassUid) return cfg.devBypassUid;
    if (!idToken) throw new AuthError("missing token");
    let uid: string;
    try {
      uid = (await auth().verifyIdToken(idToken)).uid;
    } catch (err) {
      // Log only the error code, never the token.
      const e = err as { code?: string; errorInfo?: { code?: string } };
      onError?.(e.errorInfo?.code ?? e.code ?? (err instanceof Error ? err.name : "unknown"));
      throw new AuthError("invalid token");
    }
    if (!cfg.OWNER_UID || uid !== cfg.OWNER_UID) throw new AuthError("not allowed", 403);
    return uid;
  };
}

/**
 * Google-signed OIDC tokens from Pub/Sub push and Cloud Scheduler. The token must be for this exact URL
 * and come from the invoker service account.
 */
export type InternalVerifier = (authorization: string | undefined, path: string) => Promise<void>;

export function makeInternalVerifier(opts: { serviceAccount: string; publicUrl: string }): InternalVerifier {
  const client = new OAuth2Client();
  return async (authorization, path) => {
    const token = bearer(authorization);
    if (!token) throw new AuthError("missing token");
    let email: string | undefined;
    let verified = false;
    try {
      const p = (await client.verifyIdToken({ idToken: token, audience: opts.publicUrl.replace(/\/$/, "") + path })).getPayload();
      email = p?.email;
      verified = Boolean(p?.email_verified);
    } catch {
      throw new AuthError("invalid token");
    }
    if (!verified || email !== opts.serviceAccount) throw new AuthError("not allowed", 403);
  };
}

export function bearer(header: string | undefined): string | undefined {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? "");
  return m?.[1];
}
