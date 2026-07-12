import { describe, expect, it } from "vitest";
import { isChangedPosition, parseDiff } from "../src/diff.ts";

const DIFF = `diff --git a/src/old.ts b/src/new.ts
similarity index 80%
rename from src/old.ts
rename to src/new.ts
--- a/src/old.ts
+++ b/src/new.ts
@@ -2,3 +2,4 @@
 context
-old value
+new value
+extra
 tail`;

describe("parseDiff", () => {
	it("maps changed lines on both sides of a renamed file", () => {
		const parsed = parseDiff(DIFF);
		expect(isChangedPosition(parsed, "src/old.ts", 3, "LEFT")).toBe(true);
		expect(isChangedPosition(parsed, "src/new.ts", 3, "RIGHT")).toBe(true);
		expect(isChangedPosition(parsed, "src/new.ts", 4, "RIGHT")).toBe(true);
		expect(isChangedPosition(parsed, "src/new.ts", 2, "RIGHT")).toBe(false);
	});
});
