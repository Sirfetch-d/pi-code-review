import { describe, expect, it } from "vitest";
import { runPiAgent } from "../src/pi-process.ts";
import type { ProcessRequest } from "../src/process.ts";

describe("runPiAgent", () => {
	it("passes model, thinking, and read-only tools and parses JSONL", async () => {
		let captured: ProcessRequest | undefined;
		const output = JSON.stringify({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: '{"ok":true}' }],
				stopReason: "end",
			},
		});
		const result = await runPiAgent({
			prompt: "system",
			task: "task",
			cwd: process.cwd(),
			selection: { model: "anthropic/model", thinking: "high" },
			executable: "/fake/pi",
			runner: async (request) => {
				captured = request;
				return { stdout: `${output}\n`, stderr: "", exitCode: 0 };
			},
		});
		expect(result).toBe('{"ok":true}');
		expect(captured?.args).toContain("anthropic/model");
		expect(captured?.args).toContain("high");
		expect(captured?.args).toContain("read,grep,find,ls");
		expect(captured?.args).toContain("--no-context-files");
		expect(captured?.args).toContain("--no-extensions");
	});
});
