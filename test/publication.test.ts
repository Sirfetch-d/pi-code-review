import { describe, expect, it } from "vitest";
import { buildReviewPayload } from "../src/publication.ts";
import type { ReviewResult } from "../src/types.ts";

const result: ReviewResult = {
	status: "complete",
	findings: [],
	failures: [],
	snapshot: {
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
		files: [],
		diff: "",
		linkedIssues: [],
	},
};

describe("buildReviewPayload", () => {
	it("builds a clean COMMENT review with versioned marker", () => {
		const payload = buildReviewPayload(result);
		expect(payload.event).toBe("COMMENT");
		expect(payload.body).toContain("No issues found");
		expect(payload.body).toContain(
			"Merge recommendation: Merge based on this code review.",
		);
		expect(payload.body).toContain("<!-- pi-code-review@0.1.5 head:head -->");
	});

	it("refuses incomplete reviews", () => {
		expect(() =>
			buildReviewPayload({ ...result, status: "incomplete" }),
		).toThrow();
	});

	it("localizes the final GitHub summary without changing the marker", () => {
		const payload = buildReviewPayload(result, "zh-CN");
		expect(payload.body).toContain("## 代码审查");
		expect(payload.body).toContain("未发现问题");
		expect(payload.body).toContain(
			"合并结论：从本次代码审查结果看，建议合并。",
		);
		expect(payload.body).toContain("<!-- pi-code-review@0.1.5 head:head -->");
	});
});
