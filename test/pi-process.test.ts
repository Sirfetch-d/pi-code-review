import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { runPiAgent } from "../src/pi-process.ts";
import type { ProcessRequest } from "../src/process.ts";

function messageEnd(text: string, stopReason = "end", extra?: object): string {
	return JSON.stringify({
		type: "message_end",
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			stopReason,
			...extra,
		},
	});
}

describe("runPiAgent", () => {
	it("passes model, thinking, and read-only tools and parses JSONL", async () => {
		let captured: ProcessRequest | undefined;
		const output = messageEnd('{"ok":true}');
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
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error("expected ok outcome");
		expect(result.text).toBe('{"ok":true}');
		expect(result.stopReason).toBe("end");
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
			const result = await runPiAgent({
				prompt: "system",
				task: "task",
				cwd: process.cwd(),
				selection: { model: "provider/model", thinking: "low" },
				executable,
			});
			expect(result.ok).toBe(true);
			if (!result.ok) throw new Error("expected ok outcome");
			expect(result.text).toBe("done");
		} finally {
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	it("disables all tools for formatting-only executions", async () => {
		let captured: ProcessRequest | undefined;
		const output = messageEnd('{"ok":true}');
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

	it("captures stopReason and partial text on terminated message_end", async () => {
		const output = JSON.stringify({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "partial before failure" }],
				stopReason: "error",
				errorMessage: "terminated",
			},
		});
		const result = await runPiAgent({
			prompt: "system",
			task: "task",
			cwd: process.cwd(),
			selection: { model: "provider/model", thinking: "high" },
			executable: "/fake/pi",
			runner: async () => ({ stdout: `${output}\n`, stderr: "", exitCode: 0 }),
		});
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("expected failure outcome");
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("terminated");
		expect(result.partialText).toBe("partial before failure");
	});

	it("records no partial text when no assistant text preceded failure", async () => {
		const output = JSON.stringify({
			type: "message_end",
			message: {
				role: "assistant",
				content: [],
				stopReason: "aborted",
				errorMessage: "upstream aborted",
			},
		});
		const result = await runPiAgent({
			prompt: "system",
			task: "task",
			cwd: process.cwd(),
			selection: { model: "provider/model", thinking: "high" },
			executable: "/fake/pi",
			runner: async () => ({ stdout: `${output}\n`, stderr: "", exitCode: 0 }),
		});
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("expected failure outcome");
		expect(result.stopReason).toBe("aborted");
		expect(result.errorMessage).toBe("upstream aborted");
		expect(result.partialText).toBe("");
	});

	it("captures resolved provider/model and context window from model_select", async () => {
		const modelSelect = JSON.stringify({
			type: "model_select",
			model: {
				provider: "deepseek",
				id: "deepseek-v4-pro",
				contextWindow: 1_000_000,
				maxTokens: 65536,
			},
			previousModel: undefined,
			source: "set",
		});
		const messageEndLine = messageEnd('{"ok":true}');
		const result = await runPiAgent({
			prompt: "system",
			task: "task",
			cwd: process.cwd(),
			selection: { model: "deepseek/deepseek-v4-pro", thinking: "max" },
			executable: "/fake/pi",
			runner: async () => ({
				stdout: `${modelSelect}\n${messageEndLine}\n`,
				stderr: "",
				exitCode: 0,
			}),
		});
		expect(result.ok).toBe(true);
		expect(result.resolvedModel).toEqual({
			provider: "deepseek",
			id: "deepseek-v4-pro",
			contextWindow: 1_000_000,
			maxTokens: 65536,
		});
	});
});
