import { test } from "node:test";
import assert from "node:assert/strict";
import { deletionConfirmed, lastPasswordAuthAt, REAUTH_WINDOW_SECONDS, reauthValidUntil } from "../../lib/auth/reauth-policy.ts";

const NOW = 1_796_193_844;

test("the latest password entry of the amr claim is used", () => {
  assert.equal(lastPasswordAuthAt([{ method: "password", timestamp: NOW - 900 }, { method: "password", timestamp: NOW - 10 }]), NOW - 10);
  assert.equal(lastPasswordAuthAt([{ method: "otp", timestamp: NOW }, { method: "password", timestamp: NOW - 30 }]), NOW - 30);
});

test("no password entry, string-form amr, or malformed entries never count", () => {
  assert.equal(lastPasswordAuthAt(undefined), null);
  assert.equal(lastPasswordAuthAt(null), null);
  assert.equal(lastPasswordAuthAt("password"), null);
  assert.equal(lastPasswordAuthAt(["password"]), null, "RFC 8176 strings carry no time");
  assert.equal(lastPasswordAuthAt([{ method: "otp", timestamp: NOW }]), null);
  assert.equal(lastPasswordAuthAt([{ method: "password", timestamp: String(NOW) }]), null);
  assert.equal(lastPasswordAuthAt([{ method: "password", timestamp: Number.NaN }]), null);
  assert.equal(lastPasswordAuthAt([null, 7, { method: "password" }]), null);
});

test("a password sign-in within five minutes is fresh until exactly five minutes after it", () => {
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW }], NOW), NOW + REAUTH_WINDOW_SECONDS);
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW - 299 }], NOW), NOW + 1);
});

test("at or after five minutes it is no longer fresh", () => {
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW - 300 }], NOW), null);
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW - 3600 }], NOW), null);
});

test("a refreshed token keeps the original sign-in time, so it does not become fresh", () => {
  // Observed against Supabase Auth: refresh changes iat but keeps amr[].timestamp.
  const amrAfterRefresh = [{ method: "password", timestamp: NOW - 3600 }];
  assert.equal(reauthValidUntil(amrAfterRefresh, NOW), null);
});

test("a timestamp implausibly in the future is refused; small clock skew is tolerated", () => {
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW + 3600 }], NOW), null);
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW + 30 }], NOW), NOW + 30 + REAUTH_WINDOW_SECONDS);
});

test("a custom window and a non-finite clock", () => {
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW - 50 }], NOW, 60), NOW + 10);
  assert.equal(reauthValidUntil([{ method: "password", timestamp: NOW }], Number.NaN), null);
});

test("account deletion needs the account email typed out (case and outer spaces ignored)", () => {
  assert.equal(deletionConfirmed("noura@example.com", "noura@example.com"), true);
  assert.equal(deletionConfirmed("  Noura@Example.COM ", "noura@example.com"), true);
  assert.equal(deletionConfirmed("noura@example.co", "noura@example.com"), false);
  assert.equal(deletionConfirmed("", "noura@example.com"), false);
  assert.equal(deletionConfirmed("   ", ""), false);
  assert.equal(deletionConfirmed("x@y.z", null), false);
  assert.equal(deletionConfirmed(null, "noura@example.com"), false);
  assert.equal(deletionConfirmed(42, "noura@example.com"), false);
});
