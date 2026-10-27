// Password login for the website. Users come from WEB_USERS ("name:password,name2:password2").
// Sessions are random tokens in an HttpOnly cookie, kept in data/web/sessions.json so a restart
// does not log anyone out. Repeated wrong passwords lock the address out for a while. A password
// changed on the site is kept (scrypt-hashed) in data/web/passwords.json and wins over WEB_USERS.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";

const FILE = "data/web/sessions.json";
const PASSWORDS = "data/web/passwords.json";
export const MIN_PASSWORD = 10;
const SESSION_MS = 30 * 86_400_000;
const MAX_FAILS = 8;
const LOCK_MS = 15 * 60_000;

const hash = (s: string) => createHash("sha256").update(s).digest();
const scrypt = (s: string, salt: Buffer) => scryptSync(s, salt, 32);

export class Auth {
  private users = new Map<string, Buffer>(); // name -> sha256(password) from WEB_USERS
  private changed: Record<string, string> = {}; // name -> "scrypt:<salt hex>:<hash hex>", set on the site
  private sessions = new Map<string, { user: string; exp: number }>();
  private fails = new Map<string, { n: number; until: number }>(); // ip -> failures

  constructor(spec: string, private trustProxy: boolean) {
    for (const pair of spec.split(",")) {
      const i = pair.indexOf(":");
      if (i > 0 && pair.length - i > 1) this.users.set(pair.slice(0, i).trim(), hash(pair.slice(i + 1).trim()));
    }
    try {
      if (existsSync(PASSWORDS)) this.changed = JSON.parse(readFileSync(PASSWORDS, "utf8"));
    } catch {
      // keep the WEB_USERS passwords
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
    if (!this.check(name, password, ip)) return null;
    const sid = randomBytes(32).toString("hex");
    this.sessions.set(sid, { user: name, exp: Date.now() + SESSION_MS });
    this.save();
    return sid;
  }

  /** Right password for this user? Wrong ones count toward the lockout of `ip`. */
  private check(name: string, password: string, ip: string): boolean {
    let ok = false;
    const c = this.changed[name];
    if (c) {
      const [, salt, h] = c.split(":");
      ok = timingSafeEqual(Buffer.from(h, "hex"), scrypt(password, Buffer.from(salt, "hex")));
    } else {
      const want = this.users.get(name);
      ok = !!want && timingSafeEqual(want, hash(password));
    }
    if (ok) this.fails.delete(ip);
    else {
      const f = this.fails.get(ip);
      this.fails.set(ip, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + LOCK_MS });
    }
    return ok;
  }

  /** Changes the user's password and logs out their other sessions; gives an error text or null. */
  changePassword(req: IncomingMessage, current: string, next: string): string | null {
    const sid = cookie(req, "sid") ?? "";
    const name = this.sessions.get(sid)?.user;
    if (!name) return "Not logged in";
    const ip = this.ip(req);
    const f = this.fails.get(ip);
    if (f && f.n >= MAX_FAILS && f.until > Date.now()) return "Too many wrong passwords. Try again in 15 minutes.";
    if (!this.check(name, current, ip)) return "Your current password is wrong";
    if (next.length < MIN_PASSWORD) return `The new password needs at least ${MIN_PASSWORD} characters`;
    if (next.length > 200) return "The new password is too long";
    if (next === current) return "The new password is the same as the current one";
    const salt = randomBytes(16);
    this.changed[name] = `scrypt:${salt.toString("hex")}:${scrypt(next, salt).toString("hex")}`;
    writeFileSync(PASSWORDS, JSON.stringify(this.changed, null, 2), { mode: 0o600 });
    chmodSync(PASSWORDS, 0o600);
    for (const [k, s] of this.sessions) if (s.user === name && k !== sid) this.sessions.delete(k);
    this.save();
    return null;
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
