import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptsRunRequest, mayUseLiveModel } from "./access";
import { createWindowLimiter } from "./limit";

test("a live model requires a signed-in person with a gate token", () => {
  assert.equal(mayUseLiveModel({ verified: true, kind: "person", token: "signed.jwt.value" }), true);
  assert.equal(mayUseLiveModel({ verified: false, kind: "person", token: "signed.jwt.value" }), false);
  assert.equal(mayUseLiveModel({ verified: true, kind: "key", token: "signed.jwt.value" }), false);
  assert.equal(mayUseLiveModel({ verified: true, kind: "person", token: "" }), false);
  assert.equal(mayUseLiveModel({ verified: true, kind: "person" }), false);
});

test("a run request must come from the app, not a cross-site form", () => {
  const headers = (values: Record<string, string>) => ({
    get(name: string) {
      return values[name.toLowerCase()] ?? null;
    },
  });
  assert.equal(acceptsRunRequest(headers({ "x-quorum-request": "1" })), true);
  assert.equal(
    acceptsRunRequest(headers({ "x-quorum-request": "1", "sec-fetch-site": "same-origin" })),
    true,
  );
  assert.equal(acceptsRunRequest(headers({})), false);
  assert.equal(
    acceptsRunRequest(headers({ "x-quorum-request": "1", "sec-fetch-site": "cross-site" })),
    false,
  );
});

test("the run window stops once the cap is reached and opens again after it expires", () => {
  const allow = createWindowLimiter(2, 1_000);
  assert.equal(allow(0), true);
  assert.equal(allow(10), true);
  assert.equal(allow(20), false);
  assert.equal(allow(1_010), true);
});
