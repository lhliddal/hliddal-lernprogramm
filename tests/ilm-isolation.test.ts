import { test } from "node:test";
import assert from "node:assert/strict";
import { canShareLearning, isLearningIsolated } from "../src/server/learning-isolation.ts";

test("isolated and missing sessions cannot be shared", () => {
	assert.equal(isLearningIsolated({ learningIsolated: true }), true);
	assert.equal(canShareLearning({}), true);
	assert.equal(canShareLearning({ learningIsolated: false }), true);
	assert.equal(canShareLearning({ learningIsolated: true }), false);
	assert.equal(canShareLearning(null), false);
});
