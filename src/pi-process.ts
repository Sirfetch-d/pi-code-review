import { existsSync, promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type ProcessRunner, runChecked, runProcess } from "./process.ts";
import type { ModelSelection } from "./types.ts";

export interface PiAgentRequest {
	prompt: string;
	task: string;
	cwd: string;
	selection: ModelSelection;
	signal?: AbortSignal;
	runner?: ProcessRunner;
	executable?: string;
}

function invocation(
	override: string | undefined,
	args: string[],
): { command: string; args: string[] } {
	if (override) return { command: override, args };
	const script = process.argv[1];
	if (script && !script.startsWith("/$bunfs/root/") && existsSync(script)) {
		return { command: process.execPath, args: [script, ...args] };
	}
	const runtime = path.basename(process.execPath).toLowerCase();
	return /^(node|bun)(\.exe)?$/.test(runtime)
		? { command: "pi", args }
		: { command: process.execPath, args };
}

function finalAssistantText(output: string): string {
	let finalText = "";
	for (const line of output.split("\n")) {
		if (!line.trim()) continue;
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			throw new Error("Pi subprocess returned malformed JSONL");
		}
		if (
			typeof event !== "object" ||
			event === null ||
			!("type" in event) ||
			event.type !== "message_end"
		)
			continue;
		if (
			!("message" in event) ||
			typeof event.message !== "object" ||
			event.message === null
		)
			continue;
		const message = event.message as Record<string, unknown>;
		if (message.role !== "assistant" || !Array.isArray(message.content))
			continue;
		for (const part of message.content) {
			if (
				typeof part === "object" &&
				part !== null &&
				"type" in part &&
				part.type === "text" &&
				"text" in part &&
				typeof part.text === "string"
			) {
				finalText = part.text;
			}
		}
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			throw new Error(
				typeof message.errorMessage === "string"
					? message.errorMessage
					: `Pi stopped: ${message.stopReason}`,
			);
		}
	}
	if (!finalText)
		throw new Error("Pi subprocess returned no final assistant output");
	return finalText;
}

export async function runPiAgent(request: PiAgentRequest): Promise<string> {
	const directory = await fs.mkdtemp(
		path.join(os.tmpdir(), "pi-code-review-prompt-"),
	);
	const promptPath = path.join(directory, "system.md");
	try {
		await fs.writeFile(promptPath, request.prompt, {
			encoding: "utf8",
			mode: 0o600,
		});
		const args = [
			"--mode",
			"json",
			"--print",
			"--no-session",
			"--no-extensions",
			"--no-skills",
			"--no-prompt-templates",
			"--no-themes",
			"--no-context-files",
			"--model",
			request.selection.model,
			"--thinking",
			request.selection.thinking,
			"--tools",
			"read,grep,find,ls",
			"--append-system-prompt",
			promptPath,
			request.task,
		];
		const resolved = invocation(request.executable, args);
		const result = await runChecked(request.runner ?? runProcess, {
			command: resolved.command,
			args: resolved.args,
			cwd: request.cwd,
			signal: request.signal,
		});
		return finalAssistantText(result.stdout);
	} finally {
		await fs.rm(directory, { recursive: true, force: true });
	}
}
