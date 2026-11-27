import assert from "node:assert/strict";
import { updateProfileSchema, requestEmailChangeSchema, confirmEmailChangeSchema } from "../src/modules/auth/auth.schemas.js";

assert.equal(updateProfileSchema.parse({ fullName: "  Alex Smith  " }).fullName, "Alex Smith");
for (const input of [{ fullName: "" }, { fullName: "A" }, { fullName: "X".repeat(201) }, { fullName: "Alex", email: "other@example.com" }]) {
  assert.equal(updateProfileSchema.safeParse(input).success, false);
}
console.log("PASS: self-service profile input accepts only a bounded display name");
assert.equal(requestEmailChangeSchema.safeParse({ newEmail: "new@example.com", currentPassword: "correct-pass" }).success, true);
for (const input of [
  { newEmail: "invalid", currentPassword: "correct-pass" },
  { newEmail: "new@example.com", currentPassword: "" },
  { newEmail: "new@example.com", currentPassword: "correct-pass", userId: "other" },
]) assert.equal(requestEmailChangeSchema.safeParse(input).success, false);
assert.equal(confirmEmailChangeSchema.safeParse({ token: "a".repeat(32) }).success, true);
assert.equal(confirmEmailChangeSchema.safeParse({ token: "short" }).success, false);
console.log("PASS: email-change input requires valid address/password and bounded opaque token");
