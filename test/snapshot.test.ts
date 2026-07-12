import { promises as fs } from "node:fs";
import { describe, expect, it } from "vitest";
import { writeSnapshot } from "../src/snapshot.ts";
import type { PullRequestSnapshot } from "../src/types.ts";

const snapshot: PullRequestSnapshot = {
	owner: "acme",
	repo: "widgets",
	number: 1,
	url: "https://github.com/acme/widgets/pull/1",
	state: "OPEN",
	isDraft: false,
	author: "author",
	title: "Fix widget",
	body: "Fixes #1",
	baseSha: "base",
	headSha: "head",
	files: [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 1 }],
	diff: "diff contents",
	linkedIssues: [],
};

describe("writeSnapshot", () => {
	it("writes private files and disposes idempotently", async () => {
		const files = await writeSnapshot(snapshot, []);
		const manifest = JSON.parse(
			await fs.readFile(files.manifestPath, "utf8"),
		) as Record<string, unknown>;
		expect(manifest.changedFiles).toEqual(["src/a.ts"]);
		if (process.platform !== "win32") {
			expect((await fs.stat(files.directory)).mode & 0o777).toBe(0o700);
			expect((await fs.stat(files.manifestPath)).mode & 0o777).toBe(0o600);
		}
		await files.dispose();
		await files.dispose();
		await expect(fs.stat(files.directory)).rejects.toThrow();
	});
});
