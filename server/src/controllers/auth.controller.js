import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { z } from "zod";
import {
  clearSessionCookie,
  setSessionCookie,
  signSocketTicket,
  tokenFromRequest,
  verifyToken,
} from "../middleware/auth.js";
import { env } from "../config/env.js";
import { Organization } from "../models/Organization.js";
import { User } from "../models/User.js";
import { dropPushToken } from "../services/push.js";
import { askOwner, createOrganization, findByCode, selfDTO } from "../services/organizations.js";
import { badRequest, conflict, unauthorized } from "../utils/http.js";
import { organizationCode, organizationName } from "./organization.controller.js";

const CI = { locale: "en", strength: 2 }; // case-insensitive username matching
// Compared against when the user doesn't exist so response time doesn't reveal valid usernames.
const DUMMY_HASH = bcrypt.hashSync("chitchat-timing-guard", 10);

/**
 * End-to-end encryption changes what "password" means here: the browser stretches the real
 * password and sends only a derived secret (see shared/e2ee-core.js deriveAccountKeys).
 * The server never sees the password, so it can't derive the key that seals the user's
 * private keys. Password rules (length etc.) are enforced in the client.
 */
const b64url = (min, max) => z.string().min(min).max(max).regex(/^[A-Za-z0-9_-]+$/, "Invalid encoding");
const authSecret = b64url(43, 43);
const kdf = z.object({ salt: b64url(16, 64), iterations: z.number().int().min(100_000).max(10_000_000) });
const publicKeys = z.object({ dh: b64url(43, 43), sign: b64url(43, 43) });
const keyVault = z.object({ iv: b64url(16, 16), ct: b64url(32, 2000) });
const keyMaterial = { kdf, publicKeys, keyVault };

export const registerSchema = z
  .object({
    username: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_.]{3,20}$/, "Username must be 3–20 letters, numbers, dots or underscores"),
    email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address")),
    password: authSecret,
    displayName: z.string().trim().max(40).optional(),
    // Join an organization, start one, or neither.
    organizationCode: organizationCode.optional(),
    organizationName: organizationName.optional(),
    ...keyMaterial,
  })
  .refine((v) => !(v.organizationCode && v.organizationName), { message: "Join an organization or create one, not both" });

export const preloginSchema = z.object({ identifier: z.string().trim().min(1).max(100) });

export const loginSchema = z
  .object({
    identifier: z.string().trim().optional(),
    username: z.string().trim().optional(), // accepted for older clients
    password: z.string().min(1, "Password is required").max(200),
    // Accounts created before encryption log in with the real password once, and the
    // browser sends new key material so the account is upgraded in the same request.
    upgrade: z.object({ password: authSecret, ...keyMaterial }).optional(),
  })
  .refine((v) => v.identifier || v.username, { message: "Username or email is required" });

export const passwordSchema = z.object({ currentPassword: authSecret, newPassword: authSecret, kdf, keyVault });

const findByIdentifier = (identifier) =>
  identifier.includes("@")
    ? User.findOne({ email: identifier.toLowerCase() })
    : User.findOne({ username: identifier }).collation(CI);

/** Stable fake salt for unknown accounts, so prelogin doesn't reveal which usernames exist. */
const fakeSalt = (identifier) =>
  crypto.createHmac("sha256", env.jwtSecret).update(`prelogin|${identifier.toLowerCase()}`).digest().subarray(0, 16).toString("base64url");

/** POST /auth/prelogin — how the browser should stretch this user's password. */
export async function prelogin(req, res) {
  const { identifier } = req.body;
  const user = await findByIdentifier(identifier).select("kdf").lean();
  if (user && !user.kdf?.salt) return res.json({ legacy: true });
  res.json({ kdf: user ? { salt: user.kdf.salt, iterations: user.kdf.iterations } : { salt: fakeSalt(identifier), iterations: 600_000 } });
}

export async function register(req, res) {
  const { username, email, password: secret, displayName, kdf, publicKeys, keyVault, organizationCode, organizationName } = req.body;
  const [nameTaken, emailTaken] = await Promise.all([
    User.exists({ username }).collation(CI),
    User.exists({ email }),
  ]);
  if (nameTaken) throw conflict("That username is already taken");
  if (emailTaken) throw conflict("An account with that email already exists");

  const _id = new mongoose.Types.ObjectId();
  // An account made for an organization lives only there. Joining waits for its owner.
  const created = organizationName ? await createOrganization(organizationName, _id) : null;
  const asked = organizationCode ? await findByCode(organizationCode) : null;
  let user;
  try {
    user = await User.create({
      _id,
      username,
      email,
      displayName: displayName || username,
      password: await bcrypt.hash(secret, 12),
      organization: created?._id ?? null,
      orgOnly: Boolean(created || asked),
      pendingOrganization: asked?._id ?? null,
      pendingSince: asked ? new Date() : null,
      kdf,
      publicKeys,
      keyVault,
    });
  } catch (err) {
    if (created) await Organization.deleteOne({ _id: created._id }); // don't keep the name without its owner
    throw err;
  }
  if (asked) await askOwner(user, asked);
  setSessionCookie(res, user._id);
  res.status(201).json({ user: await selfDTO(user) });
}

export async function login(req, res) {
  const identifier = req.body.identifier || req.body.username;
  const user = await findByIdentifier(identifier).select("+password");

  const ok = await bcrypt.compare(req.body.password, user?.password || DUMMY_HASH);
  if (!user || !ok) throw unauthorized("Incorrect username or password");

  if (!user.kdf?.salt) {
    const { upgrade } = req.body;
    if (!upgrade) throw badRequest("This account needs to set up encryption. Please update the app and log in again.");
    user.password = await bcrypt.hash(upgrade.password, 12);
    user.kdf = upgrade.kdf;
    user.publicKeys = upgrade.publicKeys;
    user.keyVault = upgrade.keyVault;
    await user.save();
  }

  setSessionCookie(res, user._id);
  res.json({ user: await selfDTO(user) });
}

export async function logout(req, res) {
  // The phone being signed out stops getting this account's notifications.
  const pushToken = req.body?.pushToken;
  if (typeof pushToken === "string" && pushToken.length <= 4096) await dropPushToken(pushToken).catch(() => {});
  clearSessionCookie(res);
  res.status(204).end();
}

export async function me(req, res) {
  const user = await User.findById(req.userId).lean();
  if (!user) {
    clearSessionCookie(res);
    throw unauthorized("Account no longer exists");
  }
  res.json({ user: await selfDTO(user) });
}

/** Like /me but answers 200 { user: null } for visitors, so the app can boot without an error. */
export async function session(req, res) {
  const userId = verifyToken(tokenFromRequest(req));
  const user = userId && (await User.findById(userId).lean());
  if (userId && !user) clearSessionCookie(res);
  res.json({ user: user ? await selfDTO(user) : null });
}

export async function changePassword(req, res) {
  const user = await User.findById(req.userId).select("+password");
  if (!user || !(await bcrypt.compare(req.body.currentPassword, user.password))) {
    throw badRequest("Current password is incorrect");
  }
  // The private keys stay the same; only their sealing (and the login secret) changes.
  user.password = await bcrypt.hash(req.body.newPassword, 12);
  user.kdf = req.body.kdf;
  user.keyVault = req.body.keyVault;
  await user.save();
  res.status(204).end();
}

/** Ticket + address for the realtime socket (see signSocketTicket). url is null when same-origin. */
export function socketTicket(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.json({ token: signSocketTicket(req.userId), url: env.publicUrl || null });
}
