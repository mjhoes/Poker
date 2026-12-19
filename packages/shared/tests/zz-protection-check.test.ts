import { expect, test } from "vitest";

// Fails on purpose: checks that branch protection blocks merging a PR whose CI is red. Never merge this.
test("branch protection check (fails on purpose)", () => {
  expect(1 + 1).toBe(3);
});
