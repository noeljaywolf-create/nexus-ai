export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function badRequest(message: string, code?: string): AppError {
  return new AppError(400, message, code);
}

export function unauthorized(message = "Unauthorized"): AppError {
  return new AppError(401, message, "UNAUTHORIZED");
}

export function forbidden(message = "Forbidden"): AppError {
  return new AppError(403, message, "FORBIDDEN");
}

export function notFound(message = "Not found"): AppError {
  return new AppError(404, message, "NOT_FOUND");
}

export function conflict(message: string, code = "CONFLICT"): AppError {
  return new AppError(409, message, code);
}

/** Provider/network rate limiting: retryable by the client. */
export function rateLimited(message: string, code = "RATE_LIMITED"): AppError {
  return new AppError(429, message, code);
}

/** Temporary infrastructure/provider unavailability (not an internal fault). */
export function serviceUnavailable(message: string, code = "SERVICE_UNAVAILABLE"): AppError {
  return new AppError(503, message, code);
}
