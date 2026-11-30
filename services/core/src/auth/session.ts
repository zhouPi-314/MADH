import { randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_COOKIE = 'madh_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1_000;

function tokensMatch(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

function readCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(';')) {
    const [name, ...valueParts] = part.trim().split('=');
    if (name === SESSION_COOKIE) {
      return valueParts.join('=') || null;
    }
  }

  return null;
}

export class SessionManager {
  private bootstrapAvailable = true;
  private readonly sessions = new Map<string, number>();

  constructor(
    private readonly bootstrapToken: string,
    private readonly now: () => number = Date.now,
  ) {
    if (bootstrapToken.length < 24) {
      throw new Error('bootstrap token must contain at least 24 characters');
    }
  }

  consumeBootstrap(token: string): string | null {
    if (!this.bootstrapAvailable || !tokensMatch(token, this.bootstrapToken)) {
      return null;
    }

    this.bootstrapAvailable = false;
    const session = randomBytes(32).toString('base64url');
    this.sessions.set(session, this.now() + SESSION_TTL_MS);
    return session;
  }

  hasValidSession(cookieHeader: string | undefined): boolean {
    const session = readCookie(cookieHeader);
    if (!session) {
      return false;
    }

    const expiresAt = this.sessions.get(session);
    if (!expiresAt) {
      return false;
    }

    if (expiresAt <= this.now()) {
      this.sessions.delete(session);
      return false;
    }

    return true;
  }

  createCookie(session: string): string {
    return `${SESSION_COOKIE}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1_000,
    )}`;
  }
}
