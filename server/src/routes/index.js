import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import * as auth from "../controllers/auth.controller.js";
import * as calls from "../controllers/call.controller.js";
import * as keys from "../controllers/keys.controller.js";
import * as conversations from "../controllers/conversation.controller.js";
import * as messages from "../controllers/message.controller.js";
import * as moments from "../controllers/moment.controller.js";
import * as music from "../controllers/music.controller.js";
import * as notifications from "../controllers/notification.controller.js";
import * as organizations from "../controllers/organization.controller.js";
import * as pads from "../controllers/pad.controller.js";
import * as push from "../controllers/push.controller.js";
import * as saved from "../controllers/saved.controller.js";
import { uploadFile } from "../controllers/upload.controller.js";
import * as users from "../controllers/user.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { relayCheck, relayKind } from "../services/ice.js";
import { pushStatus } from "../services/push.js";
import { upload } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";

const limiter = (windowMin, limit, message) =>
  rateLimit({ windowMs: windowMin * 60_000, limit, standardHeaders: "draft-8", legacyHeaders: false, message: { message } });

const authLimiter = limiter(15, 30, "Too many attempts, please try again in a few minutes");
const writeLimiter = limiter(1, 120, "You're sending messages too fast");
const uploadLimiter = limiter(5, 60, "Too many uploads, slow down a little");

const perPerson = (windowMin, limit, message) =>
  rateLimit({ windowMs: windowMin * 60_000, limit, standardHeaders: "draft-8", legacyHeaders: false, keyGenerator: (req) => req.userId, message: { message } });

// A shared page is saved several times a second, so it's counted per person, not per network.
const padLimiter = perPerson(1, 400, "You're changing this notepad too fast");
// A whole office can be behind one address. Also stops anyone from guessing invite codes.
const organizationLimiter = perPerson(15, 20, "Too many attempts, please try again in a few minutes");

const router = Router();

// push: whether the Android app gets notifications while closed, and what's wrong if not.
// calls.relay: which relay calls can use ("cloudflare", "turn" or "none": STUN only);
// calls.check: whether it takes our credentials ("ok", "refused", "unreachable", "error").
router.get("/health", async (_req, res) => {
  const [push, check] = await Promise.all([pushStatus(), relayCheck()]);
  res.json({ ok: true, push, calls: { relay: relayKind(), ...(check !== "none" && { check }) } });
});

// Auth
router.post("/auth/register", authLimiter, validate(auth.registerSchema), auth.register);
router.post("/auth/prelogin", authLimiter, validate(auth.preloginSchema), auth.prelogin);
router.post("/auth/login", authLimiter, validate(auth.loginSchema), auth.login);
router.post("/auth/logout", auth.logout);
router.get("/auth/session", auth.session);
router.get("/auth/me", requireAuth, auth.me);
router.get("/auth/socket-token", requireAuth, auth.socketTicket);
router.post("/auth/password", requireAuth, authLimiter, validate(auth.passwordSchema), auth.changePassword);

// A phone confirming a push arrived (its own signed receipt instead of a session)
router.post("/push/delivered", limiter(1, 600, "Too many receipts"), validate(push.deliveredSchema), push.delivered);

// "Decline" on a phone's ringing screen while the app is closed (a signed token from the call's push)
router.post("/calls/decline", limiter(1, 60, "Too many attempts"), validate(calls.declineSchema), calls.decline);

// Everything below needs a session
router.use(requireAuth);

// Calls themselves are set up over the socket (socket/calls.js); this is their list.
router.get("/calls", validate(calls.listSchema, "query"), calls.list);
router.delete("/calls", calls.clear);
router.delete("/calls/:id", calls.hide);

router.get("/users", validate(users.listUsersSchema, "query"), users.listUsers);
router.patch("/users/me", validate(users.updateMeSchema), users.updateMe);
router.get("/users/:id", users.getUser);

router.post("/push/token", validate(push.saveSchema), push.save);
router.delete("/push/token", validate(push.dropSchema), push.drop);

router.post("/organization", organizationLimiter, validate(organizations.createSchema), organizations.create);
router.post("/organization/join", organizationLimiter, validate(organizations.joinSchema), organizations.join);
router.post("/organization/leave", organizations.leave);
router.post("/organization/request/cancel", organizations.cancelRequest);
router.get("/organization/requests", organizations.requests);
router.post("/organization/requests/:userId", organizations.approve);
router.delete("/organization/requests/:userId", organizations.decline);
router.post("/organization/code", organizationLimiter, organizations.newCode);
router.delete("/organization/people/:userId", organizations.removePerson);

// Moments: a photo, video or a few words for a day
const momentLimiter = perPerson(15, 60, "You're sharing moments too fast");
router.get("/moments", validate(moments.listSchema, "query"), moments.list);
router.get("/moments/audience", validate(moments.listSchema, "query"), moments.audience);
router.post("/moments", momentLimiter, validate(moments.createSchema), moments.create);
router.post("/moments/:id/seen", moments.seen);
router.get("/moments/:id/views", moments.views);
router.post("/moments/:id/comments", perPerson(1, 30, "You're commenting too fast"), validate(moments.commentSchema), moments.comment);
router.get("/moments/:id/comments", moments.comments);
router.delete("/moments/:id", moments.remove);
// Music for moments, from the free library
router.get("/music", perPerson(1, 40, "You're searching for music too fast"), validate(music.searchSchema, "query"), music.search);
router.get("/music/:id/stream", perPerson(1, 300, "Too many songs at once"), music.stream);

router.get("/notifications", notifications.list);
router.post("/notifications/seen", notifications.markSeen);
router.delete("/notifications", notifications.clear);
router.delete("/notifications/:id", notifications.remove);

router.post("/uploads", uploadLimiter, upload.single("file"), uploadFile);

router.get("/conversations", conversations.list);
router.post("/conversations/direct", validate(conversations.directSchema), conversations.openDirect);
router.post("/conversations/group", validate(conversations.groupSchema), conversations.createGroup);
router.get("/conversations/:id", conversations.get);
router.patch("/conversations/:id", validate(conversations.updateGroupSchema), conversations.updateGroup);
router.patch("/conversations/:id/prefs", validate(conversations.prefsSchema), conversations.updatePrefs);
router.post("/conversations/:id/clear", conversations.clearHistory);
router.delete("/conversations/:id", validate(conversations.deleteSchema, "query"), conversations.remove);
router.post("/conversations/:id/members", validate(conversations.addMembersSchema), conversations.addMembers);
router.delete("/conversations/:id/members/:userId", conversations.removeMember);
router.patch("/conversations/:id/members/:userId", validate(conversations.roleSchema), conversations.updateMemberRole);
router.get("/conversations/:id/media/summary", conversations.mediaSummary);
router.get("/conversations/:id/media", validate(conversations.mediaSchema, "query"), conversations.media);
router.get("/conversations/:id/pins", conversations.pins);

router.get("/conversations/:id/pads", pads.list);
router.post("/conversations/:id/pads", writeLimiter, validate(pads.createSchema), pads.create);
router.get("/pads/:id", pads.get);
router.patch("/pads/:id", writeLimiter, validate(pads.updateSchema), pads.update);
router.delete("/pads/:id", pads.remove);
router.post("/pads/:id/updates", padLimiter, validate(pads.changeSchema), pads.addUpdate);
router.post("/pads/:id/merge", padLimiter, validate(pads.mergeSchema), pads.merge);
router.post("/pads/:id/ask", writeLimiter, pads.ask);

router.get("/saved", saved.list);
router.put("/saved/key", validate(saved.keySchema), saved.putKey);
router.post("/saved", writeLimiter, validate(saved.createSchema), saved.create);
router.patch("/saved/:id", writeLimiter, validate(saved.updateSchema), saved.update);
router.delete("/saved/:id", saved.remove);

router.get("/keys", keys.mine);
router.get("/conversations/:id/keys", validate(keys.keysQuerySchema, "query"), keys.forConversation);
router.post("/conversations/:id/keys", writeLimiter, validate(keys.rotateSchema), keys.rotate);

router.get("/conversations/:id/messages", validate(messages.listSchema, "query"), messages.list);
router.post("/conversations/:id/messages", writeLimiter, validate(messages.sendSchema), messages.send);
router.patch("/messages/:id", validate(messages.editSchema), messages.edit);
router.delete("/messages/:id", messages.remove);
router.post("/messages/:id/reactions", writeLimiter, validate(messages.reactionSchema), messages.react);
router.post("/messages/:id/pin", messages.togglePin);

export default router;
