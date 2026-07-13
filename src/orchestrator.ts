import { finalizeFindings } from "./findings.ts";
import { loadPrompt, type PromptName } from "./prompt-loader.ts";
import {
	parseReviewerOutput,
	parseSummary,
	parseTriage,
	parseValidatorOutput,
} from "./results.ts";
import type {
	Finding,
	ModelSelection,
	PullRequestSnapshot,
	ReviewerOutput,
	ReviewResult,
	ValidatorOutput,
} from "./types.ts";

export interface AgentExecution {
	prompt: string;
	task: string;
	selection: ModelSelection;
	signal?: AbortSignal;
	tools?: readonly string[];
}

export type AgentExecutor = (execution: AgentExecution) => Promise<string>;

export type ReviewStage =
	| "triage"
	| "summary"
	| "reviewers"
	| "validation"
	| "aggregation";

export type ReviewProgressEvent =
	| { type: "stage"; stage: ReviewStage; total?: number }
	| { type: "triage-complete"; review: boolean; reason: string }
	| { type: "triage-fallback"; reason: string }
	| { type: "summary-complete"; summary: string }
	| { type: "reviewer-complete"; completed: number; total: number }
	| { type: "reviewers-complete"; total: number; candidates: number }
	| { type: "validator-complete"; completed: number; total: number }
	| { type: "validation-complete"; total: number; accepted: number }
	| { type: "aggregation-complete"; findings: number }
	| { type: "failed"; stage: ReviewStage; message: string }
	| { type: "aborted"; stage: ReviewStage };

export interface OrchestratorRequest {
	snapshot: PullRequestSnapshot;
	manifestPath: string;
	selection: ModelSelection;
	execute: AgentExecutor;
	signal?: AbortSignal;
	onProgress?: (event: ReviewProgressEvent) => void | Promise<void>;
}

const TRIAGE_CONTRACT = `{"schemaVersion":1,"review":true|false,"reason":"..."}`;

const SUMMARY_CONTRACT = `{"schemaVersion":1,"summary":"..."}`;

const REVIEWER_CONTRACT = `{"schemaVersion":1,"coverage":{"complete":boolean,"reviewedFiles":["path"]},"findings":[Finding]}. Finding is either {"kind":"code","id":"...","category":"instructions|bug|regression|permission|security|maintenance|goal|scope","title":"...","description":"...","evidence":"...","introducedByPr":"...","path":"...","line":1,"side":"LEFT|RIGHT","startLine":1 optional,"suggestion":"..." optional} or {"kind":"task-omission", same base fields, "requirement":"...", "path":"..." optional}.`;

const VALIDATOR_CONTRACT = `{"schemaVersion":1,"findingId":"...","valid":boolean,"confidence":0-100 integer,"evidence":"...","rejectionReason":"..." optional,"finding":the complete corrected Finding}.`;

const TRIAGE_FALLBACK_REASON =
	"Triage did not return structured output; continuing with review by default.";

class InvalidStageOutputError extends Error {
	constructor(
		readonly stage: PromptName,
		message: string,
	) {
		super(message);
		this.name = "InvalidStageOutputError";
	}
}

async function reportProgress(
	request: OrchestratorRequest,
	event: ReviewProgressEvent,
): Promise<void> {
	try {
		await request.onProgress?.(event);
	} catch {
		// Progress is observational and must never affect review semantics.
	}
}

async function executeParsed<T>(
	request: OrchestratorRequest,
	promptName: PromptName,
	task: string,
	contract: string,
	parse: (text: string) => T,
): Promise<T> {
	const prompt = await loadPrompt(promptName);
	const output = await request.execute({
		prompt,
		task,
		selection: request.selection,
		signal: request.signal,
	});
	try {
		return parse(output);
	} catch (error) {
		const repairPrompt = await loadPrompt("repair-json");
		const repaired = await request.execute({
			prompt: repairPrompt,
			task: `Required JSON contract:\n<contract>\n${contract}\n</contract>\n\nInvalid prior response:\n<invalid-response>\n${output}\n</invalid-response>\n\nParser error: ${error instanceof Error ? error.message : "invalid output"}`,
			selection: request.selection,
			signal: request.signal,
			tools: [],
		});
		try {
			return parse(repaired);
		} catch (repairError) {
			const preview = repaired.replace(/\s+/g, " ").slice(0, 500);
			throw new InvalidStageOutputError(
				promptName,
				`${promptName} returned invalid JSON after repair: ${repairError instanceof Error ? repairError.message : "invalid output"}. Preview: ${preview || "(empty)"}`,
			);
		}
	}
}

function verifyCoverage(output: ReviewerOutput, expectedFiles: string[]): void {
	if (!output.coverage.complete)
		throw new Error("Reviewer reported incomplete coverage");
	const expected = [...new Set(expectedFiles)].sort();
	const actual = [...new Set(output.coverage.reviewedFiles)].sort();
	if (
		expected.length !== actual.length ||
		expected.some((file, index) => file !== actual[index])
	) {
		throw new Error("Reviewer coverage receipt does not match changed files");
	}
}

async function mapLimited<T, R>(
	values: T[],
	limit: number,
	mapper: (value: T) => Promise<R>,
): Promise<R[]> {
	const results: R[] = new Array(values.length);
	let next = 0;
	const workers = Array.from(
		{ length: Math.min(limit, values.length) },
		async () => {
			while (next < values.length) {
				const index = next++;
				results[index] = await mapper(values[index]);
			}
		},
	);
	await Promise.all(workers);
	return results;
}

function validatorPrompt(finding: Finding): PromptName {
	if (finding.category === "instructions") return "validate-instructions";
	if (finding.category === "goal" || finding.category === "scope")
		return "validate-objective";
	return "validate-bug";
}

export async function runReview(
	request: OrchestratorRequest,
): Promise<ReviewResult> {
	let activeStage: ReviewStage = "triage";
	try {
		const baseTask = `Snapshot manifest: ${request.manifestPath}. Read every referenced file needed for your role.`;
		await reportProgress(request, { type: "stage", stage: activeStage });
		let triage: ReturnType<typeof parseTriage>;
		try {
			triage = await executeParsed(
				request,
				"triage",
				baseTask,
				TRIAGE_CONTRACT,
				parseTriage,
			);
			await reportProgress(request, {
				type: "triage-complete",
				review: triage.review,
				reason: triage.reason,
			});
		} catch (error) {
			if (!(error instanceof InvalidStageOutputError)) throw error;
			triage = { review: true, reason: TRIAGE_FALLBACK_REASON };
			await reportProgress(request, {
				type: "triage-fallback",
				reason: TRIAGE_FALLBACK_REASON,
			});
		}
		if (!triage.review) {
			return {
				status: "skipped",
				snapshot: request.snapshot,
				findings: [],
				reason: triage.reason,
				failures: [],
			};
		}
		activeStage = "summary";
		await reportProgress(request, { type: "stage", stage: activeStage });
		const summary = await executeParsed(
			request,
			"summary",
			baseTask,
			SUMMARY_CONTRACT,
			parseSummary,
		);
		await reportProgress(request, {
			type: "summary-complete",
			summary,
		});
		const reviewerNames: PromptName[] = [
			"instructions-review",
			"instructions-review",
			"bug-review",
			"bug-review",
			"objective-review",
		];
		const reviewerTask = `${baseTask}\n\nPR summary: ${summary}\n\n${REVIEWER_CONTRACT}`;
		activeStage = "reviewers";
		await reportProgress(request, {
			type: "stage",
			stage: activeStage,
			total: reviewerNames.length,
		});
		let reviewerCompleted = 0;
		const reviewers = await Promise.all(
			reviewerNames.map(async (name) => {
				const reviewer = await executeParsed(
					request,
					name,
					reviewerTask,
					REVIEWER_CONTRACT,
					parseReviewerOutput,
				);
				verifyCoverage(
					reviewer,
					request.snapshot.files.map((file) => file.path),
				);
				reviewerCompleted += 1;
				await reportProgress(request, {
					type: "reviewer-complete",
					completed: reviewerCompleted,
					total: reviewerNames.length,
				});
				return reviewer;
			}),
		);
		const candidates = reviewers.flatMap((reviewer) => reviewer.findings);
		await reportProgress(request, {
			type: "reviewers-complete",
			total: reviewerNames.length,
			candidates: candidates.length,
		});
		activeStage = "validation";
		await reportProgress(request, {
			type: "stage",
			stage: activeStage,
			total: candidates.length,
		});
		let validatorCompleted = 0;
		const validations = await mapLimited(candidates, 4, async (finding) => {
			const validation = await executeParsed(
				request,
				validatorPrompt(finding),
				`${baseTask}\n\nCandidate finding:\n${JSON.stringify(finding)}\n\n${VALIDATOR_CONTRACT}`,
				VALIDATOR_CONTRACT,
				parseValidatorOutput,
			);
			if (
				validation.findingId !== finding.id ||
				validation.finding.id !== finding.id
			) {
				throw new Error(`Validator changed finding identity ${finding.id}`);
			}
			validatorCompleted += 1;
			await reportProgress(request, {
				type: "validator-complete",
				completed: validatorCompleted,
				total: candidates.length,
			});
			return validation;
		});
		const accepted = validations.filter(
			(validation) =>
				validation.valid &&
				validation.confidence >= 80 &&
				validation.findingId === validation.finding.id,
		).length;
		await reportProgress(request, {
			type: "validation-complete",
			total: candidates.length,
			accepted,
		});
		activeStage = "aggregation";
		await reportProgress(request, { type: "stage", stage: activeStage });
		const findings = finalizeFindings(validations, request.snapshot.diff);
		await reportProgress(request, {
			type: "aggregation-complete",
			findings: findings.length,
		});
		return {
			status: "complete",
			snapshot: request.snapshot,
			findings,
			failures: [],
		};
	} catch (error) {
		if (request.signal?.aborted) {
			await reportProgress(request, { type: "aborted", stage: activeStage });
			return {
				status: "aborted",
				snapshot: request.snapshot,
				findings: [],
				failures: [],
			};
		}
		const message =
			error instanceof Error ? error.message : "Unknown review failure";
		await reportProgress(request, {
			type: "failed",
			stage: activeStage,
			message,
		});
		return {
			status: "incomplete",
			snapshot: request.snapshot,
			findings: [],
			reason: "A required review stage failed.",
			failures: [message],
		};
	}
}

export type { ValidatorOutput };
