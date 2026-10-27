// Password login for the website. Users come from WEB_USERS ("name:password,name2:password2").
// Sessions are random tokens in an HttpOnly cookie, kept in data/web/sessions.json so a restart
// does not log anyone out. Repeated wrong passwords lock the address out for a while.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";

const FILE = "data/web/sessions.json";
const SESSION_MS = 30 * 86_400_000;
const MAX_FAILS = 8;
const LOCK_MS = 15 * 60_000;

const hash = (s: string) => createHash("sha256").update(s).digest();

export class Auth {
  private users = new Map<string, Buffer>(); // name -> sha256(password)
  private sessions = new Map<string, { user: string; exp: number }>();
  private fails = new Map<string, { n: number; until: number }>(); // ip -> failures

  constructor(spec: string, private trustProxy: boolean) {
    for (const pair of spec.split(",")) {
      const i = pair.indexOf(":");
      if (i > 0 && pair.length - i > 1) this.users.set(pair.slice(0, i).trim(), hash(pair.slice(i + 1).trim()));
    }
    try {
      if (existsSync(FILE)) this.sessions = new Map(Object.entries(JSON.parse(readFileSync(FILE, "utf8"))));
    } catch {
      // start without sessions
    }
    for (const [sid, s] of this.sessions) if (s.exp < Date.now() || !this.users.has(s.user)) this.sessions.delete(sid);
  }

  get names(): string[] {
    return [...this.users.keys()];
  }

  ip(req: IncomingMessage): string {
    const fwd = this.trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
    return fwd || req.socket.remoteAddress || "?";
  }

  /** A new session id, "locked" after too many failures, or null for a wrong name or password. */
  login(name: string, password: string, ip: string): string | "locked" | null {
    const f = this.fails.get(ip);
    if (f && f.n >= MAX_FAILS && f.until > Date.now()) return "locked";
    const want = this.users.get(name);
    if (!want || !timingSafeEqual(want, hash(password))) {
      const n = f && f.until > Date.now() ? f.n + 1 : 1;
      this.fails.set(ip, { n, until: Date.now() + LOCK_MS });
      return null;
    }
    this.fails.delete(ip);
    const sid = randomBytes(32).toString("hex");
    this.sessions.set(sid, { user: name, exp: Date.now() + SESSION_MS });
    this.save();
    return sid;
  }

  logout(req: IncomingMessage): void {
    const sid = cookie(req, "sid");
    if (sid && this.sessions.delete(sid)) this.save();
  }

  /** The logged-in user, or null. */
  user(req: IncomingMessage): string | null {
    const s = this.sessions.get(cookie(req, "sid") ?? "");
    return s && s.exp > Date.now() ? s.user : null;
  }

  cookie(sid: string, req: IncomingMessage): string {
    const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    return `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure}`;
  }

  private save(): void {
    writeFileSync(FILE, JSON.stringify(Object.fromEntries(this.sessions)), { mode: 0o600 });
  }
}

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === name) return v ?? null;
  }
  return null;
}
