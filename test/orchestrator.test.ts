import { describe, expect, it } from "vitest";
import {
	type AgentExecution,
	type ReviewProgressEvent,
	runReview,
} from "../src/orchestrator.ts";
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

const candidateFinding = {
	kind: "task-omission" as const,
	id: "missing-requirement",
	category: "goal" as const,
	title: "Required behavior is missing",
	description: "The requested behavior was not implemented.",
	evidence: "The PR requirement explicitly requests it.",
	introducedByPr: "The pull request claims to complete the requirement.",
	requirement: "Implement the requested behavior.",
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

	it("reports ordered stages and reviewer completion counts", async () => {
		const events: ReviewProgressEvent[] = [];
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => responseFor(execution),
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("complete");
		expect(
			events
				.filter((event) => event.type === "stage")
				.map((event) => event.stage),
		).toEqual(["triage", "summary", "reviewers", "validation", "aggregation"]);
		expect(
			events
				.filter((event) => event.type === "reviewer-complete")
				.map((event) => event.completed),
		).toEqual([1, 2, 3, 4, 5]);
		expect(
			events.filter((event) => event.type === "validator-complete"),
		).toEqual([]);
		expect(events.at(-1)).toEqual({
			type: "aggregation-complete",
			findings: 0,
		});
	});

	it("reports the active stage when required work fails", async () => {
		const events: ReviewProgressEvent[] = [];
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => responseFor(execution, false),
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("incomplete");
		expect(events.at(-1)).toMatchObject({
			type: "failed",
			stage: "reviewers",
		});
	});

	it("reports validator completion and aggregated finding counts", async () => {
		const events: ReviewProgressEvent[] = [];
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (execution.prompt.includes("clearly trivial")) {
					return JSON.stringify({
						schemaVersion: 1,
						review: true,
						reason: "Substantive change",
					});
				}
				if (execution.prompt.includes("Summarize the intended task")) {
					return JSON.stringify({
						schemaVersion: 1,
						summary: "Implement the requirement",
					});
				}
				if (execution.task.includes("Candidate finding:")) {
					return JSON.stringify({
						schemaVersion: 1,
						findingId: candidateFinding.id,
						valid: true,
						confidence: 90,
						evidence: "Confirmed",
						finding: candidateFinding,
					});
				}
				return JSON.stringify({
					schemaVersion: 1,
					coverage: { complete: true, reviewedFiles: ["a.ts"] },
					findings: [candidateFinding],
				});
			},
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("complete");
		expect(result.findings).toEqual([candidateFinding]);
		expect(
			events
				.filter((event) => event.type === "validator-complete")
				.map((event) => event.completed),
		).toEqual([1, 2, 3, 4, 5]);
		expect(events).toContainEqual({
			type: "validation-complete",
			total: 5,
			accepted: 5,
		});
		expect(events.at(-1)).toEqual({
			type: "aggregation-complete",
			findings: 1,
		});
	});

	it("ignores progress callback failures", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => responseFor(execution),
			onProgress: () => {
				throw new Error("UI unavailable");
			},
		});
		expect(result.status).toBe("complete");
	});
});
