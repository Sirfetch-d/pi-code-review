import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import codeReviewExtension from "../extensions/code-review.ts";

describe("code-review extension", () => {
	it("registers the command and reports invalid arguments before external work", async () => {
		let handler:
			| ((
					args: string,
					context: ExtensionCommandContext,
			  ) => Promise<void> | void)
			| undefined;
		const notify = vi.fn();
		const pi = {
			registerCommand(_name: string, options: { handler: typeof handler }) {
				handler = options.handler;
			},
			sendMessage: vi.fn(),
		} as unknown as ExtensionAPI;
		codeReviewExtension(pi);
		expect(handler).toBeDefined();
		await handler?.("--unknown", {
			ui: { notify },
		} as unknown as ExtensionCommandContext);
		expect(notify).toHaveBeenCalledWith("Unknown flag: --unknown", "error");
	});
});
