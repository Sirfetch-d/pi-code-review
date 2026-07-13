import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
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

	it("streams tool events without retaining the complete JSONL output", async () => {
		const directory = await fs.mkdtemp(
			path.join(os.tmpdir(), "pi-code-review-fake-pi-"),
		);
		const executable = path.join(directory, "pi");
		const largeText = "x".repeat(256 * 1024);
		await fs.writeFile(
			executable,
			`#!/usr/bin/env node\nfor (let i = 0; i < 12; i++) console.log(JSON.stringify({type:"tool_result_end",message:{content:${JSON.stringify(largeText)}}}));\nconsole.log(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:"done"}],stopReason:"end"}}));\n`,
			{ mode: 0o700 },
		);
		try {
			await expect(
				runPiAgent({
					prompt: "system",
					task: "task",
					cwd: process.cwd(),
					selection: { model: "provider/model", thinking: "low" },
					executable,
				}),
			).resolves.toBe("done");
		} finally {
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	it("disables all tools for formatting-only executions", async () => {
		let captured: ProcessRequest | undefined;
		const output = JSON.stringify({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: '{"ok":true}' }],
				stopReason: "end",
			},
		});
		await runPiAgent({
			prompt: "format JSON",
			task: "invalid response",
			cwd: process.cwd(),
			selection: { model: "provider/model", thinking: "high" },
			tools: [],
			executable: "/fake/pi",
			runner: async (request) => {
				captured = request;
				return { stdout: `${output}\n`, stderr: "", exitCode: 0 };
			},
		});
		expect(captured?.args).toContain("--no-tools");
		expect(captured?.args).not.toContain("--tools");
		expect(captured?.args).not.toContain("read,grep,find,ls");
	});
});
