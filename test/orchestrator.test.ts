import { describe, expect, it } from "vitest";
import {
	type AgentExecution,
	expectedChangedFiles,
	type ReviewProgressEvent,
	runReview,
} from "../src/orchestrator.ts";
import type { AgentOutcome, PullRequestSnapshot } from "../src/types.ts";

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

function success(text: string): AgentOutcome {
	return {
		ok: true,
		text,
		stopReason: "end",
		partialText: text,
		piRetryAttempts: 0,
	};
}

function terminated(errorMessage = "terminated"): AgentOutcome {
	return {
		ok: false,
		stopReason: "error",
		errorMessage,
		partialText: "partial diagnostics only",
		piRetryAttempts: 0,
	};
}

function responseFor(execution: AgentExecution, complete = true): AgentOutcome {
	if (execution.prompt.includes("clearly trivial")) {
		return success(
			JSON.stringify({
				schemaVersion: 1,
				review: true,
				reason: "Substantive change",
			}),
		);
	}
	if (execution.prompt.includes("Summarize the intended task")) {
		return success(
			JSON.stringify({ schemaVersion: 1, summary: "Fix the widget" }),
		);
	}
	return success(
		JSON.stringify({
			schemaVersion: 1,
			coverage: { complete, reviewedFiles: ["a.ts"] },
			findings: [],
		}),
	);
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
		expect(result.failures[0]).toContain("coverage mismatch after retry");
		expect(result.failures[0]).toContain("complete:false");
	});

	it("derives a sorted deduplicated expected file list", () => {
		expect(
			expectedChangedFiles({
				...snapshot,
				files: [
					{ path: "z.ts", status: "modified", additions: 1, deletions: 0 },
					{ path: "a.ts", status: "modified", additions: 1, deletions: 0 },
					{ path: "z.ts", status: "modified", additions: 1, deletions: 0 },
				],
			}),
		).toEqual(["a.ts", "z.ts"]);
	});

	it("retries only the reviewer with mismatched coverage", async () => {
		const events: ReviewProgressEvent[] = [];
		const reviewerCalls = new Map<string, number>();
		const twoFileSnapshot: PullRequestSnapshot = {
			...snapshot,
			files: [
				{ path: "b.ts", status: "modified", additions: 1, deletions: 0 },
				{ path: "a.ts", status: "modified", additions: 1, deletions: 0 },
			],
		};
		const result = await runReview({
			snapshot: twoFileSnapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return responseFor(execution);
				}
				const label = /Reviewer instance: ([^\n]+)/.exec(execution.task)?.[1];
				if (!label) throw new Error("Missing reviewer label");
				const calls = (reviewerCalls.get(label) ?? 0) + 1;
				reviewerCalls.set(label, calls);
				expect(execution.task).toContain('[\n  "a.ts",\n  "b.ts"\n]');
				return success(
					JSON.stringify({
						schemaVersion: 1,
						coverage: {
							complete: true,
							reviewedFiles:
								label === "bug-review #1" && calls === 1
									? ["a.ts"]
									: ["a.ts", "b.ts"],
						},
						findings: [],
					}),
				);
			},
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("complete");
		expect(reviewerCalls.get("bug-review #1")).toBe(2);
		expect(
			[...reviewerCalls.entries()]
				.filter(([label]) => label !== "bug-review #1")
				.sort(([left], [right]) => left.localeCompare(right)),
		).toEqual([
			["bug-review #2", 1],
			["instructions-review #1", 1],
			["instructions-review #2", 1],
			["objective-review #1", 1],
		]);
		expect(events).toContainEqual({
			type: "reviewer-coverage-retry",
			reviewer: "bug-review #1",
			missing: 1,
			unexpected: 0,
			incomplete: false,
		});
	});

	it("gives reviewer repair the exact list without snapshot context", async () => {
		let repairExecution: AgentExecution | undefined;
		let objectiveReturnedProse = false;
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (
					execution.task.includes("Reviewer instance: objective-review #1") &&
					!execution.prompt.includes("JSON formatting stage") &&
					!objectiveReturnedProse
				) {
					objectiveReturnedProse = true;
					return success(
						"I reviewed every expected changed file and found no issues.",
					);
				}
				if (execution.prompt.includes("JSON formatting stage")) {
					repairExecution = execution;
					return success(
						JSON.stringify({
							schemaVersion: 1,
							coverage: { complete: true, reviewedFiles: ["a.ts"] },
							findings: [],
						}),
					);
				}
				return responseFor(execution);
			},
		});
		expect(result.status).toBe("complete");
		expect(repairExecution?.tools).toEqual([]);
		expect(repairExecution?.task).toContain('[\n  "a.ts"\n]');
		expect(repairExecution?.task).toContain(
			"only when the invalid prior response explicitly says every expected changed file was reviewed",
		);
		expect(repairExecution?.task).not.toContain("/tmp/manifest.json");
	});

	it("reports exact persistent coverage differences", async () => {
		const twoFileSnapshot: PullRequestSnapshot = {
			...snapshot,
			files: [
				{ path: "a.ts", status: "modified", additions: 1, deletions: 0 },
				{ path: "b.ts", status: "modified", additions: 1, deletions: 0 },
			],
		};
		const result = await runReview({
			snapshot: twoFileSnapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return responseFor(execution);
				}
				const isTarget = execution.task.includes(
					"Reviewer instance: bug-review #1",
				);
				return success(
					JSON.stringify({
						schemaVersion: 1,
						coverage: {
							complete: true,
							reviewedFiles: isTarget ? ["./a.ts"] : ["a.ts", "b.ts"],
						},
						findings: [],
					}),
				);
			},
		});
		expect(result.status).toBe("incomplete");
		expect(result.failures[0]).toContain(
			"bug-review #1 coverage mismatch after retry",
		);
		expect(result.failures[0]).toContain("Missing files: a.ts, b.ts");
		expect(result.failures[0]).toContain("Unexpected files: ./a.ts");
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

	it("continues review when triage and its repair both return invalid JSON", async () => {
		const events: ReviewProgressEvent[] = [];
		let repairExecution: AgentExecution | undefined;
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (execution.prompt.includes("Decide whether this pull request")) {
					return success(
						"I reviewed the repository and this change is substantive.",
					);
				}
				if (execution.prompt.includes("JSON formatting stage")) {
					repairExecution = execution;
					return success("The pull request should be reviewed.");
				}
				return responseFor(execution);
			},
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("complete");
		expect(events).toContainEqual({
			type: "triage-fallback",
			reason:
				"Triage did not return structured output; continuing with review by default.",
		});
		expect(repairExecution?.tools).toEqual([]);
		expect(repairExecution?.task).toContain("Required JSON contract:");
		expect(repairExecution?.task).toContain('"schemaVersion":1');
		expect(repairExecution?.task).toContain("Invalid prior response:");
		expect(repairExecution?.task).not.toContain("/tmp/manifest.json");
	});

	it("uses a valid repaired triage decision", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (execution.prompt.includes("Decide whether this pull request"))
					return success("This is trivial.");
				if (execution.prompt.includes("JSON formatting stage")) {
					return success(
						JSON.stringify({
							schemaVersion: 1,
							review: false,
							reason: "Automated metadata only",
						}),
					);
				}
				throw new Error("No later stage should run");
			},
		});
		expect(result.status).toBe("skipped");
		expect(result.reason).toBe("Automated metadata only");
	});

	it("does not convert triage execution failure into a review decision", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async () => {
				throw new Error("Provider unavailable");
			},
		});
		expect(result.status).toBe("incomplete");
		expect(result.failures).toEqual(["Provider unavailable"]);
	});

	it("keeps triage cancellation aborted instead of falling back", async () => {
		const controller = new AbortController();
		const events: ReviewProgressEvent[] = [];
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			signal: controller.signal,
			execute: async () => {
				controller.abort();
				throw new Error("pi was aborted");
			},
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("aborted");
		expect(events.at(-1)).toEqual({ type: "aborted", stage: "triage" });
		expect(events.some((event) => event.type === "triage-fallback")).toBe(
			false,
		);
	});

	it("keeps double-invalid required-stage output incomplete", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (execution.prompt.includes("clearly trivial"))
					return responseFor(execution);
				return success("Natural language instead of JSON");
			},
		});
		expect(result.status).toBe("incomplete");
		expect(result.failures[0]).toContain(
			"summary returned invalid JSON after repair",
		);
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
					return success(
						JSON.stringify({
							schemaVersion: 1,
							review: true,
							reason: "Substantive change",
						}),
					);
				}
				if (execution.prompt.includes("Summarize the intended task")) {
					return success(
						JSON.stringify({
							schemaVersion: 1,
							summary: "Implement the requirement",
						}),
					);
				}
				if (execution.task.includes("Candidate finding:")) {
					return success(
						JSON.stringify({
							schemaVersion: 1,
							findingId: candidateFinding.id,
							valid: true,
							confidence: 90,
							evidence: "Confirmed",
							finding: candidateFinding,
						}),
					);
				}
				return success(
					JSON.stringify({
						schemaVersion: 1,
						coverage: { complete: true, reviewedFiles: ["a.ts"] },
						findings: [candidateFinding],
					}),
				);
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

	it("recovers a single terminated reviewer with same-spec retry and completes 5/5", async () => {
		const events: ReviewProgressEvent[] = [];
		const terminatedOnce = new Set<string>();
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return responseFor(execution);
				}
				const label = /Reviewer instance: ([^\n]+)/.exec(execution.task)?.[1];
				if (
					label === "bug-review #2" &&
					!terminatedOnce.has(label) &&
					!execution.prompt.includes("Coverage retry")
				) {
					terminatedOnce.add(label);
					return terminated("terminated");
				}
				return responseFor(execution);
			},
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("complete");
		expect(terminatedOnce.has("bug-review #2")).toBe(true);
		expect(events).toContainEqual({
			type: "reviewer-recovery-retry",
			reviewer: "bug-review #2",
			attempt: 2,
		});
		expect(events).toContainEqual({
			type: "reviewers-complete",
			total: 5,
			candidates: 0,
		});
	});

	it("keeps other reviewers' results when one fails recovery and returns incomplete", async () => {
		const events: ReviewProgressEvent[] = [];
		const attempts = new Map<string, number>();
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return responseFor(execution);
				}
				const label = /Reviewer instance: ([^\n]+)/.exec(execution.task)?.[1];
				if (label === "bug-review #1") {
					attempts.set(label, (attempts.get(label) ?? 0) + 1);
					return terminated("terminated");
				}
				return responseFor(execution);
			},
			onProgress: (event) => {
				events.push(event);
			},
		});
		expect(result.status).toBe("incomplete");
		expect(attempts.get("bug-review #1")).toBe(2);
		expect(result.failures.length).toBeGreaterThan(0);
		expect(result.failures[0]).toContain("bug-review #1");
		expect(result.failures[0]).toContain("provider/model");
		expect(result.failures[0]).toContain("terminated");
		expect(result.failures[0]).toContain("reviewers completed: 4/5");
		expect(events).toContainEqual({
			type: "reviewer-recovery-retry",
			reviewer: "bug-review #1",
			attempt: 2,
		});
		expect(events.some((event) => event.type === "reviewers-complete")).toBe(
			false,
		);
	});

	it("does not lose completed reviewer state when another fails", async () => {
		const completed = new Set<string>();
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "provider/model", thinking: "high" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return responseFor(execution);
				}
				const label = /Reviewer instance: ([^\n]+)/.exec(execution.task)?.[1];
				if (label === "bug-review #1") return terminated("terminated");
				if (label) completed.add(label);
				return responseFor(execution);
			},
			onProgress: (event) => {
				if (event.type === "reviewer-complete") {
					expect(event.completed).toBeGreaterThan(0);
				}
			},
		});
		expect(result.status).toBe("incomplete");
		expect(completed.size).toBe(4);
	});

	it("reports structured failure with model, thinking, attempt and stop reason", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "deepseek/deepseek-v4-pro", thinking: "max" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return responseFor(execution);
				}
				const label = /Reviewer instance: ([^\n]+)/.exec(execution.task)?.[1];
				if (label === "objective-review #1") return terminated("terminated");
				return responseFor(execution);
			},
		});
		expect(result.status).toBe("incomplete");
		expect(result.failures[0]).toContain("objective-review #1");
		expect(result.failures[0]).toContain("deepseek/deepseek-v4-pro");
		expect(result.failures[0]).toContain("thinking: max");
		expect(result.failures[0]).toContain("stop reason: error");
		expect(result.failures[0]).toContain("attempt: 2");
		expect(result.failures[0]).toContain("reviewers completed: 4/5");
	});

	it("fails before validation when subprocess resolved model differs from request", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "deepseek/deepseek-v4-pro", thinking: "max" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return {
						...responseFor(execution),
						resolvedModel: {
							provider: "anthropic",
							id: "claude-sonnet-4",
							contextWindow: 200000,
							maxTokens: 8192,
						},
					};
				}
				return responseFor(execution);
			},
		});
		expect(result.status).toBe("incomplete");
		expect(result.failures[0]).toContain("model mismatch");
		expect(result.failures[0]).toContain("deepseek/deepseek-v4-pro");
		expect(result.failures[0]).toContain("anthropic/claude-sonnet-4");
	});

	it("reports the failed stage when a reviewer subprocess resolves the wrong model", async () => {
		const result = await runReview({
			snapshot,
			manifestPath: "/tmp/manifest.json",
			selection: { model: "deepseek/deepseek-v4-pro", thinking: "max" },
			execute: async (execution) => {
				if (
					execution.prompt.includes("clearly trivial") ||
					execution.prompt.includes("Summarize the intended task")
				) {
					return responseFor(execution);
				}
				const label = /Reviewer instance: ([^\n]+)/.exec(execution.task)?.[1];
				if (label === "bug-review #1") {
					return {
						...terminated("terminated"),
						resolvedModel: {
							provider: "anthropic",
							id: "claude-sonnet-4",
							contextWindow: 200000,
							maxTokens: 8192,
						},
					};
				}
				return responseFor(execution);
			},
		});
		expect(result.status).toBe("incomplete");
		expect(result.failures[0]).toContain("bug-review #1");
		expect(result.failures[0]).toContain("model mismatch");
	});
});
