import { test } from "node:test";
import assert from "node:assert/strict";
import { pluralForm, withLocale } from "../../lib/i18n/config.ts";
import ar from "../../lib/i18n/dictionaries/ar.ts";
import en from "../../lib/i18n/dictionaries/en.ts";
import { isAuthRoute } from "../../lib/nav.ts";

test("Arabic version count uses the CLDR forms: one, two, few (3–10), many (11–99)", () => {
  const f = ar.memory.versionsCount;
  assert.equal(pluralForm(f, 1, "ar"), "نسخة واحدة");
  assert.equal(pluralForm(f, 2, "ar"), "نسختان");
  assert.equal(pluralForm(f, 3, "ar"), "{n} نسخ");
  assert.equal(pluralForm(f, 10, "ar"), "{n} نسخ");
  assert.equal(pluralForm(f, 11, "ar"), "{n} نسخة");
  assert.equal(pluralForm(f, 100, "ar"), "{n} نسخة");
});

test("English version count: singular for 1, plural otherwise; missing forms fall back to other", () => {
  const f = en.memory.versionsCount;
  assert.equal(pluralForm(f, 1, "en"), "{n} version");
  assert.equal(pluralForm(f, 2, "en"), "{n} versions");
  assert.equal(pluralForm(f, 0, "en"), "{n} versions");
  assert.equal(pluralForm({ other: "x" }, 1, "ar"), "x");
});

test("withLocale swaps only the locale segment", () => {
  assert.equal(withLocale("/ar/brain", "en"), "/en/brain");
  assert.equal(withLocale("/en", "ar"), "/ar");
});

test("auth routes are sign-in and the auth callback only", () => {
  assert.equal(isAuthRoute("/ar/sign-in"), true);
  assert.equal(isAuthRoute("/en/auth/callback"), true);
  assert.equal(isAuthRoute("/en"), false);
  assert.equal(isAuthRoute("/ar/settings"), false);
  assert.equal(isAuthRoute("/ar/sign-in-help"), false);
});
