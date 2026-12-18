import bcrypt from "bcryptjs";
import { z } from "zod";
import {
  clearSessionCookie,
  setSessionCookie,
  signSocketTicket,
  tokenFromRequest,
  verifyToken,
} from "../middleware/auth.js";
import { env } from "../config/env.js";
import { User, toSelfUser } from "../models/User.js";
import { badRequest, conflict, unauthorized } from "../utils/http.js";

const CI = { locale: "en", strength: 2 }; // case-insensitive username matching
// Compared against when the user doesn't exist so response time doesn't reveal valid usernames.
const DUMMY_HASH = bcrypt.hashSync("chitchat-timing-guard", 10);

const password = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password must be at most 72 characters");

export const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_.]{3,20}$/, "Username must be 3–20 letters, numbers, dots or underscores"),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address")),
  password,
  displayName: z.string().trim().max(40).optional(),
});

export const loginSchema = z
  .object({
    identifier: z.string().trim().optional(),
    username: z.string().trim().optional(), // accepted for older clients
    password: z.string().min(1, "Password is required").max(200),
  })
  .refine((v) => v.identifier || v.username, { message: "Username or email is required" });

export const passwordSchema = z.object({ currentPassword: z.string().min(1), newPassword: password });

export async function register(req, res) {
  const { username, email, password: plain, displayName } = req.body;
  const [nameTaken, emailTaken] = await Promise.all([
    User.exists({ username }).collation(CI),
    User.exists({ email }),
  ]);
  if (nameTaken) throw conflict("That username is already taken");
  if (emailTaken) throw conflict("An account with that email already exists");

  const user = await User.create({
    username,
    email,
    displayName: displayName || username,
    password: await bcrypt.hash(plain, 12),
  });
  setSessionCookie(res, user._id);
  res.status(201).json({ user: toSelfUser(user) });
}

export async function login(req, res) {
  const identifier = req.body.identifier || req.body.username;
  const query = identifier.includes("@")
    ? User.findOne({ email: identifier.toLowerCase() })
    : User.findOne({ username: identifier }).collation(CI);
  const user = await query.select("+password");

  const ok = await bcrypt.compare(req.body.password, user?.password || DUMMY_HASH);
  if (!user || !ok) throw unauthorized("Incorrect username or password");

  setSessionCookie(res, user._id);
  res.json({ user: toSelfUser(user) });
}

export function logout(_req, res) {
  clearSessionCookie(res);
  res.status(204).end();
}

export async function me(req, res) {
  const user = await User.findById(req.userId).lean();
  if (!user) {
    clearSessionCookie(res);
    throw unauthorized("Account no longer exists");
  }
  res.json({ user: toSelfUser(user) });
}

/** Like /me but answers 200 { user: null } for visitors, so the app can boot without an error. */
export async function session(req, res) {
  const userId = verifyToken(tokenFromRequest(req));
  const user = userId && (await User.findById(userId).lean());
  if (userId && !user) clearSessionCookie(res);
  res.json({ user: user ? toSelfUser(user) : null });
}

export async function changePassword(req, res) {
  const user = await User.findById(req.userId).select("+password");
  if (!user || !(await bcrypt.compare(req.body.currentPassword, user.password))) {
    throw badRequest("Current password is incorrect");
  }
  user.password = await bcrypt.hash(req.body.newPassword, 12);
  await user.save();
  res.status(204).end();
}

/** Ticket + address for the realtime socket (see signSocketTicket). url is null when same-origin. */
export function socketTicket(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.json({ token: signSocketTicket(req.userId), url: env.publicUrl || null });
}
