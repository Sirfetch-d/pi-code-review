import { spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type ProcessRunner, runChecked } from "./process.ts";
import type { ModelSelection } from "./types.ts";

export interface PiAgentRequest {
	prompt: string;
	task: string;
	cwd: string;
	selection: ModelSelection;
	signal?: AbortSignal;
	runner?: ProcessRunner;
	executable?: string;
	tools?: readonly string[];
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

function updateFinalText(line: string, current: string): string {
	if (!line.trim()) return current;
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
		event.type !== "message_end" ||
		!("message" in event) ||
		typeof event.message !== "object" ||
		event.message === null
	) {
		return current;
	}
	const message = event.message as Record<string, unknown>;
	if (message.stopReason === "error" || message.stopReason === "aborted") {
		throw new Error(
			typeof message.errorMessage === "string"
				? message.errorMessage
				: `Pi stopped: ${message.stopReason}`,
		);
	}
	if (message.role !== "assistant" || !Array.isArray(message.content))
		return current;
	let updated = current;
	for (const part of message.content) {
		if (
			typeof part === "object" &&
			part !== null &&
			"type" in part &&
			part.type === "text" &&
			"text" in part &&
			typeof part.text === "string"
		) {
			updated = part.text;
		}
	}
	return updated;
}

function runStreamingPi(
	command: string,
	args: string[],
	cwd: string,
	signal?: AbortSignal,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			cwd,
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let buffer = "";
		let stderr = "";
		let finalText = "";
		let failure: Error | undefined;
		let aborted = false;
		let closed = false;
		let killTimer: NodeJS.Timeout | undefined;

		const fail = (error: Error) => {
			if (failure) return;
			failure = error;
			child.kill("SIGTERM");
		};
		const processLine = (line: string) => {
			try {
				finalText = updateFinalText(line, finalText);
			} catch (error) {
				fail(
					error instanceof Error ? error : new Error("Invalid Pi JSONL event"),
				);
			}
		};
		child.stdout.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) processLine(line);
			if (buffer.length > 16 * 1024 * 1024)
				fail(new Error("Pi emitted an oversized JSONL record"));
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (stderr.length < 1024 * 1024) stderr += chunk.toString("utf8");
		});
		const abort = () => {
			aborted = true;
			child.kill("SIGTERM");
			killTimer = setTimeout(() => {
				if (!closed) child.kill("SIGKILL");
			}, 5000);
		};
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
		child.on("error", (error) =>
			fail(new Error(`Failed to start ${command}: ${error.message}`)),
		);
		child.on("close", (exitCode) => {
			closed = true;
			if (killTimer) clearTimeout(killTimer);
			signal?.removeEventListener("abort", abort);
			if (buffer.trim() && !failure) processLine(buffer);
			if (failure) reject(failure);
			else if (aborted) reject(new Error(`${command} was aborted`));
			else if (exitCode !== 0)
				reject(
					new Error(`${command} exited with ${exitCode}: ${stderr.trim()}`),
				);
			else if (!finalText)
				reject(new Error("Pi subprocess returned no final assistant output"));
			else resolve(finalText);
		});
	});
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
		const toolArgs =
			request.tools?.length === 0
				? ["--no-tools"]
				: [
						"--tools",
						(request.tools ?? ["read", "grep", "find", "ls"]).join(","),
					];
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
			...toolArgs,
			"--append-system-prompt",
			promptPath,
			request.task,
		];
		const resolved = invocation(request.executable, args);
		if (!request.runner) {
			return await runStreamingPi(
				resolved.command,
				resolved.args,
				request.cwd,
				request.signal,
			);
		}
		const result = await runChecked(request.runner, {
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
