/**
 * Verify a JSON Web Token (HS256) in Node.js before trusting its claims.
 * Authentication middleware calls this for every request with a Bearer token.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyJwt(token, secret) {
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) throw new Error("malformed token");
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error("bad signature");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (claims.exp && claims.exp * 1000 < Date.now()) throw new Error("token expired");
  return claims;
}
