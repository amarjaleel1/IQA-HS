/**
 * Minimal reverse proxy for an Express app: forwards /api requests to the backend service
 * and adds a request id header for tracing.
 */
import { randomUUID } from "node:crypto";

export function proxyMiddleware(backendUrl) {
  return async (req, res) => {
    const response = await fetch(new URL(req.url, backendUrl), {
      method: req.method,
      headers: { ...req.headers, "x-request-id": randomUUID() },
    });
    res.status(response.status).send(await response.text());
  };
}
