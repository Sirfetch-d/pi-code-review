import { describe, expect, it } from "vitest";
import { publishReview, type ReviewPayload } from "../src/github.ts";
import type { ProcessRequest } from "../src/process.ts";

describe("publishReview", () => {
	it("submits one atomic review payload through stdin", async () => {
		const requests: ProcessRequest[] = [];
		const payload: ReviewPayload = {
			commit_id: "head",
			event: "COMMENT",
			body: "review",
			comments: [],
		};
		await publishReview("acme", "widgets", 7, payload, {
			cwd: "/repo",
			runner: async (request) => {
				requests.push(request);
				return { stdout: "{}", stderr: "", exitCode: 0 };
			},
		});
		expect(requests).toHaveLength(1);
		expect(requests[0].args).toContain("repos/acme/widgets/pulls/7/reviews");
		expect(requests[0].input).toBe(JSON.stringify(payload));
	});
});
