import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { hashPassword } from "../src/lib/password.js";
import { cacheService } from "../src/cache/cacheService.js";
import { notifyIfUnrecognizedLogin, parseDeviceLabel } from "../src/services/loginSecurityService.js";

describe("Login direct auth, bot guards, account lockout & Version B alert", () => {
  const unique = Date.now();
  const testEmail = `login-v2-${unique}@zalisk-test.com`;
  const testPassword = "StrongPassword123!";
  let createdUser = null;

  before(async () => {
    const passwordHash = await hashPassword(testPassword);
    createdUser = await prisma.user.create({
      data: {
        firstName: "Japhet",
        lastName: "Tester",
        email: testEmail,
        passwordHash,
        emailVerified: true,
      },
    });
  });

  after(async () => {
    if (createdUser?.id) {
      await cacheService.del(`auth:known_devices:${createdUser.id}`).catch(() => {});
      await prisma.session.deleteMany({ where: { userId: createdUser.id } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: createdUser.id } }).catch(() => {});
    }
    await prisma.$disconnect().catch(() => {});
  });

  it("keeps OTP mandatory on /api/auth/register", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({
        firstName: "Aline",
        lastName: "Mabiala",
        email: `reg-otp-${unique}@zalisk-test.com`,
        password: testPassword,
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.requiresOtp, true);
    assert.equal(res.body.purpose, "REGISTRATION");
    assert.ok(res.body.tempToken);

    await prisma.pendingRegistration.deleteMany({
      where: { email: `reg-otp-${unique}@zalisk-test.com` },
    }).catch(() => {});
  });

  it("rejects honeypot-filled submissions cleanly with 400", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({
        email: testEmail,
        password: testPassword,
        website: "https://spam-bot.invalid",
      });

    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
  });

  it("rejects superhuman fast form submission (< 400ms) cleanly with 400", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({
        email: testEmail,
        password: testPassword,
        formLoadedAt: Date.now() - 50,
      });

    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
  });

  it("authenticates directly with valid credentials (no OTP, no Turnstile) and sets session cookie", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({
        email: testEmail,
        password: testPassword,
        website: "",
        formLoadedAt: Date.now() - 2500,
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.requiresOtp, undefined);
    assert.equal(res.body.requiresCaptcha, undefined);
    assert.ok(res.body.user);
    assert.equal(res.body.user.email, testEmail);

    const cookies = res.headers["set-cookie"] || [];
    assert.ok(cookies.some((c) => c.startsWith("zadesk_session=")));
  });

  it("locks account temporarily after 5 consecutive bad passwords without Turnstile", async () => {
    const targetEmail = `lock-v2-${unique}@zalisk-test.com`;
    for (let i = 0; i < 5; i++) {
      const badRes = await request(app)
        .post("/api/auth/login")
        .send({
          email: targetEmail,
          password: "WrongPassword!",
        });
      assert.equal(badRes.status, 401);
      assert.equal(badRes.body.requiresCaptcha, undefined);
    }

    const lockedRes = await request(app)
      .post("/api/auth/login")
      .send({
        email: targetEmail,
        password: "WrongPassword!",
      });
    assert.equal(lockedRes.status, 429);
    assert.equal(lockedRes.body.success, false);
  });

  it("parses device labels and runs Version B unrecognized login alert safely even on HTTP 429 simulation", async () => {
    assert.equal(
      parseDeviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0"),
      "Chrome sur Windows"
    );

    const simUser = {
      id: `sim-${unique}`,
      firstName: "Test",
      email: `simulate-429-${unique}@zalisk-test.com`,
    };

    await assert.doesNotReject(() =>
      notifyIfUnrecognizedLogin({
        user: simUser,
        ipAddress: "::ffff:197.214.12.1",
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1",
      })
    );

    const cached = await cacheService.get(`auth:known_devices:${simUser.id}`);
    assert.ok(Array.isArray(cached) && cached.length === 1);
    await cacheService.del(`auth:known_devices:${simUser.id}`);
  });
});
