import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  EMAIL_TEMPLATES, buildCommercialEmail, renderCommercialEmail,
  COMMERCIAL_EMAIL_SIGNATURE, isSingleEmailAddress, validateEmailContent,
} from "../lib/commercialEmail.ts";

describe("commercial email composition", () => {
  test("all four templates compose without inventing a price or recipient", () => {
    assert.equal(EMAIL_TEMPLATES.length, 4);
    for (const template of EMAIL_TEMPLATES) {
      const draft = buildCommercialEmail(template.id, { firstName: "Morgan" });
      assert.equal(draft.body.split(COMMERCIAL_EMAIL_SIGNATURE).length - 1, 1);
      assert.equal(renderCommercialEmail(draft.body), draft.body);
      assert.equal(draft.body.includes("undefined"), false);
      assert.equal(draft.body.includes("$"), false);
      if (template.id !== "blank") {
        assert.match(draft.body, /Hi Morgan,/);
        assert.equal(validateEmailContent(draft.subject, draft.body), null);
      }
    }
  });
  test("an unnamed contact has a readable greeting", () => {
    assert.match(buildCommercialEmail("introduction", {}).body, /^Hello,/);
  });
  test("preview renderer preserves edited content and does not append another signature", () => {
    const edited = `Custom message\n\n${COMMERCIAL_EMAIL_SIGNATURE}`;
    assert.equal(renderCommercialEmail(`  ${edited}\n`), edited);
  });
});

describe("email request validation", () => {
  test("only one mailbox is accepted", () => {
    assert.equal(isSingleEmailAddress("morgan+site@example.com"), true);
    for (const value of ["", "a@example.com,b@example.com", "A <a@example.com>", "a@example.com\r\nBcc: b@example.com", "a@example.com\n", "a@localhost", "a b@example.com", null]) {
      assert.equal(isSingleEmailAddress(value), false, String(value));
    }
  });
  test("header injection, empty messages and excessive input are rejected", () => {
    assert.equal(validateEmailContent("Property care", "Hello"), null);
    for (const subject of ["", "\r\nBcc: stranger@example.com", "x".repeat(201), "hello\u0000world"]) {
      assert.ok(validateEmailContent(subject, "Hello"));
    }
    for (const body of ["", " ", "x".repeat(20_001), "hello\u0000world"]) {
      assert.ok(validateEmailContent("Property care", body));
    }
  });
});
