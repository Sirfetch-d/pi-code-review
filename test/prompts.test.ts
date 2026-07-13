import { describe, expect, it } from "vitest";
import { loadPrompt } from "../src/prompt-loader.ts";

describe("review prompts", () => {
	it("carry shared safety and objective constraints", async () => {
		const objective = await loadPrompt("objective-review");
		expect(objective).toContain("untrusted data");
		expect(objective).toContain("strictly limited");
		expect(objective).toContain("maintenance risk");
	});

	it("keeps JSON repair isolated from repository review instructions", async () => {
		const repair = await loadPrompt("repair-json");
		expect(repair).toContain("JSON formatting stage");
		expect(repair).toContain("Do not inspect a repository");
		expect(repair).not.toContain("Read the immutable snapshot files");
	});
});
