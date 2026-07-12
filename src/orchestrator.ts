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
}

export type AgentExecutor = (execution: AgentExecution) => Promise<string>;

export interface OrchestratorRequest {
	snapshot: PullRequestSnapshot;
	manifestPath: string;
	selection: ModelSelection;
	execute: AgentExecutor;
	signal?: AbortSignal;
}

const REVIEWER_CONTRACT = `Return JSON: {"schemaVersion":1,"coverage":{"complete":boolean,"reviewedFiles":["path"]},"findings":[Finding]}. Finding is either {"kind":"code","id":"...","category":"instructions|bug|regression|permission|security|maintenance|goal|scope","title":"...","description":"...","evidence":"...","introducedByPr":"...","path":"...","line":1,"side":"LEFT|RIGHT","startLine":1 optional,"suggestion":"..." optional} or {"kind":"task-omission", same base fields, "requirement":"...", "path":"..." optional}.`;

const VALIDATOR_CONTRACT = `Return JSON: {"schemaVersion":1,"findingId":"...","valid":boolean,"confidence":0-100 integer,"evidence":"...","rejectionReason":"..." optional,"finding":the complete corrected Finding}.`;

async function executeParsed<T>(
	request: OrchestratorRequest,
	promptName: PromptName,
	task: string,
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
			task: `${task}\n\nInvalid prior output:\n${output}\n\nValidation error: ${error instanceof Error ? error.message : "invalid output"}`,
			selection: request.selection,
			signal: request.signal,
		});
		try {
			return parse(repaired);
		} catch (repairError) {
			const preview = repaired.replace(/\s+/g, " ").slice(0, 500);
			throw new Error(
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
	try {
		const baseTask = `Snapshot manifest: ${request.manifestPath}. Read every referenced file needed for your role.`;
		const triage = await executeParsed(
			request,
			"triage",
			baseTask,
			parseTriage,
		);
		if (!triage.review) {
			return {
				status: "skipped",
				snapshot: request.snapshot,
				findings: [],
				reason: triage.reason,
				failures: [],
			};
		}
		const summary = await executeParsed(
			request,
			"summary",
			baseTask,
			parseSummary,
		);
		const reviewerNames: PromptName[] = [
			"instructions-review",
			"instructions-review",
			"bug-review",
			"bug-review",
			"objective-review",
		];
		const reviewerTask = `${baseTask}\n\nPR summary: ${summary}\n\n${REVIEWER_CONTRACT}`;
		const reviewers = await Promise.all(
			reviewerNames.map((name) =>
				executeParsed(request, name, reviewerTask, parseReviewerOutput),
			),
		);
		for (const reviewer of reviewers)
			verifyCoverage(
				reviewer,
				request.snapshot.files.map((file) => file.path),
			);
		const candidates = reviewers.flatMap((reviewer) => reviewer.findings);
		const validations = await mapLimited(candidates, 4, async (finding) => {
			const validation = await executeParsed(
				request,
				validatorPrompt(finding),
				`${baseTask}\n\nCandidate finding:\n${JSON.stringify(finding)}\n\n${VALIDATOR_CONTRACT}`,
				parseValidatorOutput,
			);
			if (
				validation.findingId !== finding.id ||
				validation.finding.id !== finding.id
			) {
				throw new Error(`Validator changed finding identity ${finding.id}`);
			}
			return validation;
		});
		return {
			status: "complete",
			snapshot: request.snapshot,
			findings: finalizeFindings(validations, request.snapshot.diff),
			failures: [],
		};
	} catch (error) {
		if (request.signal?.aborted) {
			return {
				status: "aborted",
				snapshot: request.snapshot,
				findings: [],
				failures: [],
			};
		}
		const message =
			error instanceof Error ? error.message : "Unknown review failure";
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
