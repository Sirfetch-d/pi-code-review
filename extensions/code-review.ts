import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseArguments } from "../src/arguments.ts";
import {
	publishReview,
	resolvePullRequest,
	verifyLocalCheckout,
} from "../src/github.ts";
import { resolveInstructions } from "../src/instructions.ts";
import { runReview } from "../src/orchestrator.ts";
import { runPiAgent } from "../src/pi-process.ts";
import { buildReviewPayload } from "../src/publication.ts";
import { renderReport } from "../src/report.ts";
import { writeSnapshot } from "../src/snapshot.ts";
import { THINKING_LEVELS, type ThinkingLevel } from "../src/types.ts";

function display(pi: ExtensionAPI, content: string): void {
	pi.sendMessage(
		{ customType: "pi-code-review", content, display: true },
		{ triggerTurn: false },
	);
}

export default function codeReviewExtension(pi: ExtensionAPI): void {
	pi.registerCommand("code-review", {
		description: "Review a GitHub pull request with independent Pi agents",
		handler: async (args, ctx) => {
			try {
				const options = parseArguments(args);
				if (!ctx.model) throw new Error("No active Pi model is selected");
				const inheritedThinking = pi.getThinkingLevel();
				if (!THINKING_LEVELS.includes(inheritedThinking as ThinkingLevel)) {
					throw new Error(
						`Unsupported active thinking level: ${inheritedThinking}`,
					);
				}
				const selection = {
					model: options.model ?? `${ctx.model.provider}/${ctx.model.id}`,
					thinking: options.thinking ?? (inheritedThinking as ThinkingLevel),
				};
				ctx.ui.notify("Resolving pull request", "info");
				const resolved = await resolvePullRequest(options.target, {
					cwd: ctx.cwd,
					signal: ctx.signal,
				});
				const { snapshot } = resolved;
				if (snapshot.state !== "OPEN" || snapshot.isDraft) {
					display(
						pi,
						`## Code review skipped\n\nPull request is ${snapshot.isDraft ? "a draft" : snapshot.state.toLowerCase()}.`,
					);
					return;
				}
				if (options.comment && snapshot.existingReviewUrl) {
					display(
						pi,
						`## Code review skipped\n\nThis head SHA was already reviewed: ${snapshot.existingReviewUrl}`,
					);
					return;
				}
				await verifyLocalCheckout(
					resolved.repositoryRoot,
					snapshot.headSha,
					undefined,
					ctx.signal,
				);
				const instructions = await resolveInstructions(
					resolved.repositoryRoot,
					snapshot.files,
				);
				const files = await writeSnapshot(snapshot, instructions);
				try {
					ctx.ui.notify("Running independent reviewers", "info");
					const result = await runReview({
						snapshot,
						manifestPath: files.manifestPath,
						selection,
						signal: ctx.signal,
						execute: (execution) =>
							runPiAgent({
								...execution,
								cwd: resolved.repositoryRoot,
							}),
					});
					display(pi, renderReport(result));
					if (!options.comment) return;
					if (result.status !== "complete") {
						ctx.ui.notify("Incomplete review was not published", "warning");
						return;
					}
					await publishReview(
						snapshot.owner,
						snapshot.repo,
						snapshot.number,
						buildReviewPayload(result),
						{ cwd: resolved.repositoryRoot, signal: ctx.signal },
					);
					ctx.ui.notify("GitHub review published", "info");
				} finally {
					await files.dispose();
				}
			} catch (error) {
				ctx.ui.notify(
					error instanceof Error ? error.message : "Code review failed",
					"error",
				);
			}
		},
	});
}
