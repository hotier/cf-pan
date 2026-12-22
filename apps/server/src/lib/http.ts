import { DriverError } from "@cf-pan/sdk";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const badRequest = (msg: string) => new ApiError(400, "BAD_REQUEST", msg);
export const unauthorized = (msg = "login required") => new ApiError(401, "UNAUTHORIZED", msg);
export const forbidden = (msg = "permission denied") => new ApiError(403, "FORBIDDEN", msg);
export const notFound = (msg = "not found") => new ApiError(404, "NOT_FOUND", msg);

export function ok<T>(c: Context, data: T, status: ContentfulStatusCode = 200) {
  return c.json({ data }, status);
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const d = DriverError.from(err);
  if (d.code === "INTERNAL") console.error(err);
  // An upstream storage rejecting its own credentials is not a cf-pan session error.
  // Keep it out of HTTP 401 so the web client doesn't sign the user out.
  if (d.code === "UNAUTHORIZED") return new ApiError(502, "UPSTREAM_UNAUTHORIZED", d.detail);
  return new ApiError(d.status, d.code, d.detail);
}

export async function readJson<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw badRequest("invalid JSON body");
  }
}
