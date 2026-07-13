import { describe, expect, it } from "vitest";
import { resolvePullRequest, verifyLocalCheckout } from "../src/github.ts";
import type { ProcessRequest, ProcessResult } from "../src/process.ts";

function pullRequestData(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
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
		reviews: [],
		...overrides,
	};
}

function linkedIssueReference(number: number): Record<string, unknown> {
	return {
		number,
		url: `https://github.com/acme/widgets/issues/${number}`,
		repository: {
			name: "widgets",
			owner: { login: "acme" },
		},
	};
}

function initialOutputs(data: Record<string, unknown>): ProcessResult[] {
	return [
		{ stdout: "", stderr: "", exitCode: 0 },
		{ stdout: "/repo\n", stderr: "", exitCode: 0 },
		{
			stdout: JSON.stringify({ nameWithOwner: "acme/widgets" }),
			stderr: "",
			exitCode: 0,
		},
		{ stdout: JSON.stringify(data), stderr: "", exitCode: 0 },
	];
}

describe("resolvePullRequest", () => {
	it("resolves a numbered PR and detects a same-head marker", async () => {
		const requests: ProcessRequest[] = [];
		const outputs: ProcessResult[] = [
			...initialOutputs(
				pullRequestData({
					reviews: [
						{
							body: "<!-- pi-code-review@0.1.0 head:head -->",
							url: "https://github.com/review",
						},
					],
				}),
			),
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

	it("hydrates a lightweight linked issue reference", async () => {
		const requests: ProcessRequest[] = [];
		const outputs = initialOutputs(
			pullRequestData({
				closingIssuesReferences: [linkedIssueReference(12)],
			}),
		);
		const runner = async (request: ProcessRequest): Promise<ProcessResult> => {
			requests.push(request);
			const output = outputs.shift();
			if (output) return output;
			if (request.args[0] === "issue") {
				return {
					stdout: JSON.stringify({
						number: 12,
						title: "Task",
						body: "Required behavior",
						url: "https://github.com/acme/widgets/issues/12",
					}),
					stderr: "",
					exitCode: 0,
				};
			}
			if (request.args[0] === "pr" && request.args[1] === "diff") {
				return { stdout: "diff", stderr: "", exitCode: 0 };
			}
			throw new Error("Unexpected process call");
		};

		const result = await resolvePullRequest(
			{ kind: "number", number: 7 },
			{ cwd: "/repo", runner },
		);

		expect(result.snapshot.linkedIssues).toEqual([
			{
				number: 12,
				title: "Task",
				body: "Required behavior",
				url: "https://github.com/acme/widgets/issues/12",
			},
		]);
		expect(requests).toContainEqual(
			expect.objectContaining({
				args: [
					"issue",
					"view",
					"12",
					"--repo",
					"acme/widgets",
					"--json",
					"number,title,body,url",
				],
			}),
		);
	});

	it("preserves linked issue order when hydration completes out of order", async () => {
		const outputs = initialOutputs(
			pullRequestData({
				closingIssuesReferences: [
					linkedIssueReference(12),
					linkedIssueReference(13),
				],
			}),
		);
		const runner = async (request: ProcessRequest): Promise<ProcessResult> => {
			const output = outputs.shift();
			if (output) return output;
			if (request.args[0] === "issue") {
				const number = Number(request.args[2]);
				await new Promise((resolve) =>
					setTimeout(resolve, number === 12 ? 10 : 0),
				);
				return {
					stdout: JSON.stringify({
						number,
						title: `Task ${number}`,
						body: "",
						url: `https://github.com/acme/widgets/issues/${number}`,
					}),
					stderr: "",
					exitCode: 0,
				};
			}
			return { stdout: "diff", stderr: "", exitCode: 0 };
		};

		const result = await resolvePullRequest(
			{ kind: "number", number: 7 },
			{ cwd: "/repo", runner },
		);
		expect(result.snapshot.linkedIssues.map((issue) => issue.number)).toEqual([
			12, 13,
		]);
	});

	it("limits linked issue hydration to four concurrent requests", async () => {
		const issueNumbers = [12, 13, 14, 15, 16, 17];
		const outputs = initialOutputs(
			pullRequestData({
				closingIssuesReferences: issueNumbers.map(linkedIssueReference),
			}),
		);
		let activeHydrations = 0;
		let maximumHydrations = 0;
		const runner = async (request: ProcessRequest): Promise<ProcessResult> => {
			const output = outputs.shift();
			if (output) return output;
			if (request.args[0] === "issue") {
				activeHydrations += 1;
				maximumHydrations = Math.max(maximumHydrations, activeHydrations);
				await new Promise((resolve) => setTimeout(resolve, 5));
				activeHydrations -= 1;
				const number = Number(request.args[2]);
				return {
					stdout: JSON.stringify({
						number,
						title: `Task ${number}`,
						body: "",
						url: `https://github.com/acme/widgets/issues/${number}`,
					}),
					stderr: "",
					exitCode: 0,
				};
			}
			return { stdout: "diff", stderr: "", exitCode: 0 };
		};

		const result = await resolvePullRequest(
			{ kind: "number", number: 7 },
			{ cwd: "/repo", runner },
		);

		expect(maximumHydrations).toBe(4);
		expect(result.snapshot.linkedIssues.map((issue) => issue.number)).toEqual(
			issueNumbers,
		);
	});

	it("identifies a linked issue when hydration fails", async () => {
		const outputs = initialOutputs(
			pullRequestData({
				closingIssuesReferences: [linkedIssueReference(12)],
			}),
		);
		await expect(
			resolvePullRequest(
				{ kind: "number", number: 7 },
				{
					cwd: "/repo",
					runner: async () =>
						outputs.shift() ?? {
							stdout: "",
							stderr: "not found",
							exitCode: 1,
						},
				},
			),
		).rejects.toThrow(
			"Unable to load linked issue acme/widgets#12: gh exited with 1: not found",
		);
	});

	it("reports the exact malformed linked issue field", async () => {
		const reference = linkedIssueReference(12);
		(reference.repository as Record<string, unknown>).owner = {};
		const outputs = initialOutputs(
			pullRequestData({ closingIssuesReferences: [reference] }),
		);
		await expect(
			resolvePullRequest(
				{ kind: "number", number: 7 },
				{
					cwd: "/repo",
					runner: async () => {
						const output = outputs.shift();
						if (!output) throw new Error("Unexpected process call");
						return output;
					},
				},
			),
		).rejects.toThrow("closingIssuesReferences[0].repository.owner.login");
	});

	it("does not load a diff or linked issues for a draft PR", async () => {
		const requests: ProcessRequest[] = [];
		const outputs = initialOutputs(
			pullRequestData({
				isDraft: true,
				closingIssuesReferences: [linkedIssueReference(12)],
			}),
		);
		const result = await resolvePullRequest(
			{ kind: "number", number: 7 },
			{
				cwd: "/repo",
				runner: async (request) => {
					requests.push(request);
					const output = outputs.shift();
					if (!output) throw new Error("Unexpected process call");
					return output;
				},
			},
		);

		expect(requests).toHaveLength(4);
		expect(result.snapshot.diff).toBe("");
		expect(result.snapshot.linkedIssues).toEqual([]);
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
