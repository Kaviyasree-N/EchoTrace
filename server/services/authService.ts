import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { getDb, type DbUser } from '../database/db.ts';
import { seedUserWorkspace } from '../database/seed.ts';

export interface PublicUser {
  id: number;
  name: string;
  email: string;
  created_at: string;
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_ROUNDS = 10;
const TOKEN_EXPIRY = '24h';

// Never hardcode a fallback secret literal; generate an ephemeral runtime secret if env var is unset
const EPHEMERAL_JWT_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  return EPHEMERAL_JWT_SECRET;
}

function toPublicUser(user: DbUser): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    created_at: user.created_at,
  };
}

export function signAuthToken(user: PublicUser): string {
  return jwt.sign(
    {
      sub: String(user.id),
      email: user.email,
      name: user.name,
    },
    getJwtSecret(),
    { expiresIn: TOKEN_EXPIRY }
  );
}

export function verifyAuthToken(token: string): PublicUser | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as jwt.JwtPayload;
    const userId = Number(decoded.sub);
    if (!Number.isInteger(userId) || userId <= 0) return null;

    const db = getDb();
    const userRow = db
      .prepare(`SELECT id, name, email, password_hash, created_at FROM users WHERE id = ?`)
      .get(userId) as DbUser | undefined;
    if (!userRow) return null;

    return toPublicUser(userRow);
  } catch {
    return null;
  }
}

export function validateSignupInput(name: unknown, email: unknown, password: unknown): {
  valid: boolean;
  error?: string;
  cleanName?: string;
  cleanEmail?: string;
  cleanPassword?: string;
} {
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
    return { valid: false, error: 'Name must be between 2 and 80 characters.' };
  }
  if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim().toLowerCase()) || email.trim().length > 160) {
    return { valid: false, error: 'Please enter a valid email address.' };
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  return {
    valid: true,
    cleanName: name.trim(),
    cleanEmail: email.trim().toLowerCase(),
    cleanPassword: password,
  };
}

export async function signupCaregiver(
  name: unknown,
  email: unknown,
  password: unknown
): Promise<{ ok: true; user: PublicUser; token: string } | { ok: false; status: number; error: string }> {
  const check = validateSignupInput(name, email, password);
  if (!check.valid || !check.cleanName || !check.cleanEmail || !check.cleanPassword) {
    return { ok: false, status: 400, error: check.error || 'Invalid signup input.' };
  }

  const db = getDb();
  const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(check.cleanEmail) as { id: number } | undefined;
  if (existing) {
    return { ok: false, status: 409, error: 'An account with this email already exists.' };
  }

  const passwordHash = await bcrypt.hash(check.cleanPassword, BCRYPT_ROUNDS);
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  try {
    const result = db
      .prepare(`INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)`)
      .run(check.cleanName, check.cleanEmail, passwordHash, now);

    const userId = Number(result.lastInsertRowid);
    // Initialize default rooms for the new caregiver workspace (empty events/alerts for real isolation, rooms ready)
    seedUserWorkspace(userId, false);

    const publicUser: PublicUser = {
      id: userId,
      name: check.cleanName,
      email: check.cleanEmail,
      created_at: now,
    };

    const token = signAuthToken(publicUser);
    return { ok: true, user: publicUser, token };
  } catch (err: any) {
    if (String(err?.message || '').includes('UNIQUE')) {
      return { ok: false, status: 409, error: 'An account with this email already exists.' };
    }
    throw err;
  }
}

export async function loginCaregiver(
  email: unknown,
  password: unknown
): Promise<{ ok: true; user: PublicUser; token: string } | { ok: false; status: number; error: string }> {
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    return { ok: false, status: 400, error: 'Email and password are required.' };
  }

  const cleanEmail = email.trim().toLowerCase();
  const db = getDb();
  const userRow = db
    .prepare(`SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?`)
    .get(cleanEmail) as DbUser | undefined;

  if (!userRow) {
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }

  const matches = await bcrypt.compare(password, userRow.password_hash);
  if (!matches) {
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }

  // Ensure default rooms exist if user logged in before rooms were seeded
  seedUserWorkspace(userRow.id, false);

  const publicUser = toPublicUser(userRow);
  const token = signAuthToken(publicUser);
  return { ok: true, user: publicUser, token };
}

export async function changeCaregiverPassword(
  userId: number,
  currentPassword: unknown,
  newPassword: unknown
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
    return { ok: false, status: 400, error: 'Current and new passwords are required.' };
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    return { ok: false, status: 400, error: 'New password must be at least 8 characters long.' };
  }

  const db = getDb();
  const userRow = db
    .prepare(`SELECT id, password_hash FROM users WHERE id = ?`)
    .get(userId) as { id: number; password_hash: string } | undefined;

  if (!userRow) {
    return { ok: false, status: 404, error: 'User account not found.' };
  }

  const matches = await bcrypt.compare(currentPassword, userRow.password_hash);
  if (!matches) {
    return { ok: false, status: 401, error: 'Current password is incorrect.' };
  }

  const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, userId);
  return { ok: true };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Invalid authorization header.' });
    return;
  }

  const user = verifyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'Session expired or invalid token. Please sign in again.' });
    return;
  }

  req.user = user;
  next();
}
