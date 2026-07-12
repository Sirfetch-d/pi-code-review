import { describe, expect, it } from "vitest";
import { parseReviewerOutput, parseValidatorOutput } from "../src/results.ts";

const finding = {
	kind: "code",
	id: "f1",
	category: "bug",
	title: "Wrong value",
	description: "The new value is always wrong.",
	evidence: "The added line returns false.",
	introducedByPr: "The line is added by this PR.",
	path: "src/a.ts",
	line: 3,
	side: "RIGHT",
};

describe("agent result parsing", () => {
	it("parses reviewer and validator contracts", () => {
		const reviewer = parseReviewerOutput(
			JSON.stringify({
				schemaVersion: 1,
				coverage: { complete: true, reviewedFiles: ["src/a.ts"] },
				findings: [finding],
			}),
		);
		expect(reviewer.findings).toHaveLength(1);
		const validator = parseValidatorOutput(
			JSON.stringify({
				schemaVersion: 1,
				findingId: "f1",
				valid: true,
				confidence: 95,
				evidence: "Confirmed",
				finding,
			}),
		);
		expect(validator.confidence).toBe(95);
	});

	it("accepts a JSON Markdown fence", () => {
		const output = {
			schemaVersion: 1,
			coverage: { complete: true, reviewedFiles: ["src/a.ts"] },
			findings: [],
		};
		expect(
			parseReviewerOutput(`\`\`\`json\n${JSON.stringify(output)}\n\`\`\``),
		).toEqual(output);
	});

	it.each([
		{ ...finding, path: "../secret" },
		{ ...finding, line: 0 },
		{ ...finding, category: "style" },
	])("rejects unsafe or invalid findings", (invalid) => {
		expect(() =>
			parseReviewerOutput(
				JSON.stringify({
					schemaVersion: 1,
					coverage: { complete: true, reviewedFiles: ["src/a.ts"] },
					findings: [invalid],
				}),
			),
		).toThrow();
	});
});
