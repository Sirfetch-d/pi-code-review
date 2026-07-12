import type { Finding, ReviewResult } from "./types.ts";

function findingText(finding: Finding, index: number): string {
	const location =
		finding.kind === "code"
			? `\`${finding.path}:${finding.line}\``
			: finding.path
				? `task requirement near \`${finding.path}\``
				: "task requirement";
	return `${index + 1}. **${finding.title}** (${location})\n\n   ${finding.description}\n\n   Evidence: ${finding.evidence}`;
}

export function renderReport(result: ReviewResult): string {
	if (result.status === "skipped")
		return `## Code review skipped\n\n${result.reason ?? "Review was not required."}`;
	if (result.status === "aborted") return "## Code review aborted";
	if (result.status === "incomplete") {
		return `## Code review incomplete\n\n${result.reason ?? "A required review stage failed."}\n\n${result.failures.map((failure) => `- ${failure}`).join("\n")}`;
	}
	if (result.findings.length === 0) {
		return "## Code review\n\nNo issues found. Checked task completion, scope, bugs, regressions, permission and security risks, maintenance risks, and AGENTS.md compliance.";
	}
	return `## Code review\n\nFound ${result.findings.length} high-confidence issue${result.findings.length === 1 ? "" : "s"}:\n\n${result.findings.map(findingText).join("\n\n")}`;
}
