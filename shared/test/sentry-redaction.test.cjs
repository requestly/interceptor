// Runs against the built CJS dist through the package `exports` map (self-reference).
// Run: npm run build && npm run test:sentry-redaction
const test = require("node:test");
const assert = require("node:assert/strict");
const { redactSentryPayload } = require("@requestly/shared/helpers/sentry-redaction");

test("home path: given homeDir", () => {
  const out = redactSentryPayload({ message: "ENOENT: open '/Users/alice/x/requestly.json'" }, { homeDir: "/Users/alice" });
  assert.equal(out.message, "ENOENT: open '<home>/x/requestly.json'");
});

test("home path: shape fallback without homeDir; URL path left alone", () => {
  const out = redactSentryPayload({ a: "open 'C:\\Users\\John O'Hurley\\f.txt'", b: "https://h.io/Users/42" });
  assert.equal(out.a, "open '<home>\\f.txt'");
  assert.equal(out.b, "https://h.io/Users/42");
});

test("email: value and key; Sentry sdk/os names kept", () => {
  const out = redactSentryPayload({
    message: "invite failed for bob.smith@example.com",
    user: { email: "x", display_name: "Bob" },
    sdk: { name: "sentry.javascript.electron" },
    contexts: { os: { name: "macOS" }, profile: { name: "Bob" } },
  });
  assert.equal(out.message, "invite failed for <email>");
  assert.deepEqual(out.user, { email: "[PII]", display_name: "[PII]" });
  assert.equal(out.sdk.name, "sentry.javascript.electron");
  assert.equal(out.contexts.os.name, "macOS");
  assert.equal(out.contexts.profile.name, "[PII]");
});

test("Bearer, Basic, auth headers; prose kept", () => {
  const out = redactSentryPayload({
    message: "sent Bearer abc.def|123 and Basic dXNlcjpwYXNz",
    note: "Basic usage of Basic authentication",
    headers: { Authorization: "Bearer x", "set-cookie": ["a=1", "b=2"] },
  });
  assert.equal(out.message, "sent Bearer [redacted] and Basic [redacted]");
  assert.equal(out.note, "Basic usage of Basic authentication");
  assert.deepEqual(out.headers, { Authorization: "[REDACTED]", "set-cookie": ["[REDACTED]", "[REDACTED]"] });
});

test("token= in a query string; lookalike params kept", () => {
  const out = redactSentryPayload({ url: "wss://h.io/ws?token=s3cr3t&tokenizer=x&not_a_token=1" });
  assert.equal(out.url, "wss://h.io/ws?token=[redacted]&tokenizer=x&not_a_token=1");
});

test("card (Luhn + issuer) and phone; timestamp kept", () => {
  const out = redactSentryPayload({ message: "card 4111111111111111 at 1733812345678 call +91 98765 43210" });
  assert.equal(out.message, "card <card> at 1733812345678 call <phone>");
});

test("cyclic object: no throw, cycle points at the redacted copy, input not mutated", () => {
  const input = { message: "mail a@b.co" };
  input.self = input;
  const out = redactSentryPayload(input);
  assert.equal(out.message, "mail <email>");
  assert.equal(out.self, out);
  assert.equal(input.message, "mail a@b.co");
  assert.equal(input.self, input);
});

test("clean payload returned by reference", () => {
  const input = { level: "error", tags: { area: "rules" } };
  assert.equal(redactSentryPayload(input, { homeDir: "/Users/alice" }), input);
});
