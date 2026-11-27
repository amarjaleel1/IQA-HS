import type { NextConfig } from "next";

/**
 * Baseline HTTP security headers. A Content-Security-Policy is intentionally not set yet:
 * Transformers.js downloads the MiniLM model and ONNX WASM from external CDNs at runtime,
 * and a CSP must be verified against a live deployment before it is enforced
 * (see AUDIT_REMEDIATION.md).
 */
export const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Voice search uses the microphone from this origin only.
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
