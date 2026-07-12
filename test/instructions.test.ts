import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveInstructions } from "../src/instructions.ts";

const directories: string[] = [];

afterEach(async () => {
	await Promise.all(
		directories
			.splice(0)
			.map((directory) => fs.rm(directory, { recursive: true, force: true })),
	);
});

describe("resolveInstructions", () => {
	it("maps root and nested AGENTS.md files to their changed paths", async () => {
		const root = await fs.mkdtemp(
			path.join(os.tmpdir(), "pi-review-instructions-"),
		);
		directories.push(root);
		await fs.mkdir(path.join(root, "src", "nested"), { recursive: true });
		await fs.writeFile(path.join(root, "AGENTS.md"), "root rules");
		await fs.writeFile(path.join(root, "src", "AGENTS.md"), "src rules");

		const result = await resolveInstructions(root, [
			{
				path: "src/nested/a.ts",
				status: "modified",
				additions: 1,
				deletions: 0,
			},
			{ path: "README.md", status: "modified", additions: 1, deletions: 0 },
		]);

		expect(result).toEqual([
			{
				path: "AGENTS.md",
				content: "root rules",
				appliesTo: ["README.md", "src/nested/a.ts"],
			},
			{
				path: "src/AGENTS.md",
				content: "src rules",
				appliesTo: ["src/nested/a.ts"],
			},
		]);
	});

	it("rejects a changed path outside the repository", async () => {
		const root = await fs.mkdtemp(
			path.join(os.tmpdir(), "pi-review-instructions-"),
		);
		directories.push(root);
		await expect(
			resolveInstructions(root, [
				{ path: "../secret", status: "modified", additions: 1, deletions: 0 },
			]),
		).rejects.toThrow("escapes repository root");
	});
});
