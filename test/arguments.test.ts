import { describe, expect, it } from "vitest";
import { parseArguments } from "../src/arguments.ts";

describe("parseArguments", () => {
	it("uses the current branch by default", () => {
		expect(parseArguments("")).toEqual({
			target: { kind: "current" },
			comment: false,
		});
	});

	it("parses a PR number and comment flag", () => {
		expect(parseArguments("123 --comment")).toEqual({
			target: { kind: "number", number: 123 },
			comment: true,
		});
	});

	it("parses a complete PR URL", () => {
		expect(
			parseArguments("https://github.com/acme/widgets/pull/42/").target,
		).toEqual({
			kind: "url",
			url: "https://github.com/acme/widgets/pull/42",
			owner: "acme",
			repo: "widgets",
			number: 42,
		});
	});

	it("parses quoted model and thinking overrides", () => {
		expect(
			parseArguments('--model "anthropic/claude-opus-4-6" --thinking high'),
		).toMatchObject({
			model: "anthropic/claude-opus-4-6",
			thinking: "high",
		});
	});

	it.each([
		"0",
		"https://example.com/acme/widgets/pull/42",
		"1 2",
		"--unknown",
		"--model",
		"--thinking impossible",
		"--comment --comment",
		"'unterminated",
	])("rejects invalid input %s", (input) => {
		expect(() => parseArguments(input)).toThrow();
	});
});
