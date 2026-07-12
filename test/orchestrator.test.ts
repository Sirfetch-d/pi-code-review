import { describe, expect, it } from "vitest";
import { type AgentExecution, runReview } from "../src/orchestrator.ts";
import type { PullRequestSnapshot } from "../src/types.ts";

const snapshot: PullRequestSnapshot = {
	owner: "acme",
	repo: "widgets",
	number: 1,
	url: "https://github.com/acme/widgets/pull/1",
	state: "OPEN",
	isDraft: false,
	author: "dev",
	title: "Fix",
	body: "",
	baseSha: "base",
	headSha: "head",
	files: [{ path: "a.ts", status: "modified", additions: 1, deletions: 0 }],
	diff: "",
	linkedIssues: [],
};

function responseFor(execution: AgentExecution, complete = true): string {
	if (execution.prompt.includes("clearly trivial")) {
		return JSON.stringify({
			schemaVersion: 1,
			review: true,
			reason: "Substantive change",
		});
	}
	if (execution.prompt.includes("Summarize the intended task")) {
		return JSON.stringify({ schemaVersion: 1, summary: "Fix the widget" });
	}
	return JSON.stringify({
		schemaVersion: 1,
		coverage: { complete, reviewedFiles: ["a.ts"] },
		findings: [],
	});
}

describe("runReview", () => {
	it("runs five reviewers and returns a complete clean review", async () => {
		const executions: AgentExecution[] = [];
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				executions.push(execution);
				return responseFor(execution);
			},
		});
		expect(result.status).toBe("complete");
		expect(executions).toHaveLength(7);
		expect(
			executions.filter((execution) =>
				execution.prompt.includes("coverage receipt"),
			),
		).toHaveLength(5);
	});

	it("fails closed when reviewer coverage is incomplete", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => responseFor(execution, false),
		});
		expect(result.status).toBe("incomplete");
		expect(result.failures[0]).toContain("incomplete coverage");
	});
});
