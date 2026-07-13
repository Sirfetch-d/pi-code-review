import { describe, expect, it } from "vitest";
import { renderReport } from "../src/report.ts";
import type { ReviewResult } from "../src/types.ts";

const cleanResult: ReviewResult = {
	status: "complete",
	findings: [],
	failures: [],
};

describe("renderReport", () => {
	it("keeps English as the default", () => {
		const report = renderReport(cleanResult);
		expect(report).toContain("No issues found");
		expect(report).toContain(
			"Merge recommendation: Merge based on this code review.",
		);
	});

	it("localizes only the final report template to Chinese", () => {
		const report = renderReport(cleanResult, "zh-CN");
		expect(report).toContain("## 代码审查");
		expect(report).toContain("未发现问题");
		expect(report).toContain("AGENTS.md 合规性");
		expect(report).toContain("合并结论：从本次代码审查结果看，建议合并。");
	});

	it("preserves finding content while localizing labels", () => {
		const report = renderReport(
			{
				...cleanResult,
				findings: [
					{
						kind: "task-omission",
						id: "f1",
						category: "goal",
						title: "Original finding title",
						description: "Original finding description",
						evidence: "Original evidence",
						introducedByPr: "The PR omitted it",
						requirement: "Required behavior",
					},
				],
			},
			"zh-CN",
		);
		expect(report).toContain("发现 1 个高置信问题");
		expect(report).toContain("Original finding title");
		expect(report).toContain("证据: Original evidence");
		expect(report).toContain(
			"合并结论：不建议当前合并，请先解决上述高置信问题。",
		);
	});

	it("does not recommend merging an incomplete review", () => {
		const report = renderReport({
			status: "incomplete",
			findings: [],
			failures: ["reviewer failed"],
		});
		expect(report).toContain("Merge recommendation: Unable to determine.");
		expect(report).not.toContain("Merge based on this code review");
	});
});
