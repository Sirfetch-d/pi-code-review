import { describe, expect, it } from "vitest";
import { finalizeFindings } from "../src/findings.ts";
import type { CodeFinding, ValidatorOutput } from "../src/types.ts";

const diff = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1 +1 @@
-old
+new`;

const finding: CodeFinding = {
	kind: "code",
	id: "f1",
	category: "bug",
	title: "Wrong",
	description: "Wrong result",
	evidence: "Added line",
	introducedByPr: "New line",
	path: "a.ts",
	line: 1,
	side: "RIGHT",
};

function validation(overrides: Partial<ValidatorOutput> = {}): ValidatorOutput {
	return {
		schemaVersion: 1,
		findingId: "f1",
		valid: true,
		confidence: 90,
		evidence: "Confirmed",
		finding,
		...overrides,
	};
}

describe("finalizeFindings", () => {
	it("keeps validated changed-line findings and deduplicates them", () => {
		expect(finalizeFindings([validation(), validation()], diff)).toEqual([
			finding,
		]);
	});

	it("filters low confidence and unchanged positions", () => {
		expect(finalizeFindings([validation({ confidence: 79 })], diff)).toEqual(
			[],
		);
		expect(
			finalizeFindings(
				[validation({ finding: { ...finding, line: 2 } })],
				diff,
			),
		).toEqual([]);
	});
});
