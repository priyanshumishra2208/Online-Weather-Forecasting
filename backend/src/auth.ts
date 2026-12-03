import { createHash, randomBytes } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { db } from "./database.js";

export type UserRole = "user" | "admin";
export type PublicUser = { id: number; username: string; email: string; role: UserRole; createdAt: string };

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
      sessionToken?: string;
    }
  }
}

const cookieName = "atmos_session";
const sessionDurationDays = 14;
const production = process.env.NODE_ENV === "production";
const sessionCookieOptions = {
  httpOnly: true,
  secure: production,
  sameSite: production ? "none" as const : "lax" as const,
  path: "/",
};

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function toPublicUser(row: { id: number; username: string; email: string; role: UserRole; created_at: string }): PublicUser {
  return { id: row.id, username: row.username, email: row.email, role: row.role, createdAt: row.created_at };
}

export function createSession(userId: number, response: Parameters<RequestHandler>[1]) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + sessionDurationDays * 86400000).toISOString();
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(tokenHash, userId, expiresAt);
  response.cookie(cookieName, token, {
    ...sessionCookieOptions,
    maxAge: sessionDurationDays * 86400000,
  });
}

export function clearSession(request: Request, response: Parameters<RequestHandler>[1]) {
  const token = request.cookies?.[cookieName] as string | undefined;
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  response.clearCookie(cookieName, sessionCookieOptions);
}

export const loadUser: RequestHandler = (request, _response, next) => {
  const token = request.cookies?.[cookieName] as string | undefined;
  if (token) {
    const row = db.prepare(`
      SELECT users.id, users.username, users.email, users.role, users.created_at
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.active = 1
    `).get(hashToken(token), new Date().toISOString()) as { id: number; username: string; email: string; role: UserRole; created_at: string } | undefined;
    if (row) {
      request.user = toPublicUser(row);
      request.sessionToken = token;
    }
  }
  next();
};

export const requireAuth: RequestHandler = (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: "Please sign in to continue." });
    return;
  }
  next();
};

export const requireAdmin: RequestHandler = (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: "Please sign in to continue." });
    return;
  }
  if (request.user.role !== "admin") {
    response.status(403).json({ error: "Administrator access is required." });
    return;
  }
  next();
};

export function publicUser(row: { id: number; username: string; email: string; role: UserRole; created_at: string }): PublicUser {
  return toPublicUser(row);
}