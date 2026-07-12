import { describe, expect, it } from "vitest";
import { resolvePullRequest, verifyLocalCheckout } from "../src/github.ts";
import type { ProcessRequest, ProcessResult } from "../src/process.ts";

describe("resolvePullRequest", () => {
	it("resolves a numbered PR and detects a same-head marker", async () => {
		const requests: ProcessRequest[] = [];
		const outputs: ProcessResult[] = [
			{ stdout: "", stderr: "", exitCode: 0 },
			{ stdout: "/repo\n", stderr: "", exitCode: 0 },
			{
				stdout: JSON.stringify({ nameWithOwner: "acme/widgets" }),
				stderr: "",
				exitCode: 0,
			},
			{
				stdout: JSON.stringify({
					number: 7,
					url: "https://github.com/acme/widgets/pull/7",
					state: "OPEN",
					isDraft: false,
					author: { login: "dev" },
					title: "Fix",
					body: "Body",
					baseRefOid: "base",
					headRefOid: "head",
					files: [
						{
							path: "a.ts",
							changeType: "MODIFIED",
							additions: 1,
							deletions: 0,
						},
					],
					closingIssuesReferences: [],
					comments: [],
					reviews: [
						{
							body: "<!-- pi-code-review@0.1.0 head:head -->",
							url: "https://github.com/review",
						},
					],
				}),
				stderr: "",
				exitCode: 0,
			},
			{ stdout: "diff", stderr: "", exitCode: 0 },
		];
		const runner = async (request: ProcessRequest) => {
			requests.push(request);
			const output = outputs.shift();
			if (!output) throw new Error("Unexpected process call");
			return output;
		};

		const result = await resolvePullRequest(
			{ kind: "number", number: 7 },
			{ cwd: "/repo", runner },
		);
		expect(result.snapshot.existingReviewUrl).toBe("https://github.com/review");
		expect(result.snapshot.diff).toBe("diff");
		expect(requests[3].args).toContain("7");
	});
});

describe("verifyLocalCheckout", () => {
	it("accepts the exact clean PR head", async () => {
		const outputs: ProcessResult[] = [
			{ stdout: "head\n", stderr: "", exitCode: 0 },
			{ stdout: "", stderr: "", exitCode: 0 },
		];
		await expect(
			verifyLocalCheckout("/repo", "head", async () => {
				const output = outputs.shift();
				if (!output) throw new Error("Unexpected process call");
				return output;
			}),
		).resolves.toBeUndefined();
	});

	it("rejects a mismatched head", async () => {
		await expect(
			verifyLocalCheckout("/repo", "expected", async () => ({
				stdout: "actual\n",
				stderr: "",
				exitCode: 0,
			})),
		).rejects.toThrow("does not match PR head");
	});
});
