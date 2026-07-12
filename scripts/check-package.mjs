import { spawnSync } from "node:child_process";

const result = spawnSync("npm", ["pack", "--dry-run", "--json"], {
	encoding: "utf8",
	shell: false,
});

if (result.status !== 0) {
	process.stderr.write(result.stderr || result.stdout);
	process.exit(result.status ?? 1);
}

const parsed = JSON.parse(result.stdout);
if (!Array.isArray(parsed) || !parsed[0] || !Array.isArray(parsed[0].files)) {
	throw new Error("npm pack returned an unexpected manifest");
}

const files = new Set(parsed[0].files.map((entry) => entry.path));
for (const required of [
	"extensions/code-review.ts",
	"src/orchestrator.ts",
	"src/prompts/shared.md",
	"src/prompts/objective-review.md",
	"README.md",
	"CHANGELOG.md",
	"LICENSE",
]) {
	if (!files.has(required))
		throw new Error(`npm package is missing ${required}`);
}

for (const forbidden of ["node_modules/", "test/", ".github/"]) {
	if ([...files].some((file) => file.startsWith(forbidden))) {
		throw new Error(`npm package unexpectedly contains ${forbidden}`);
	}
}

process.stdout.write(`Verified ${files.size} packaged files.\n`);
