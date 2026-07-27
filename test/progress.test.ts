import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewProgressPresenter } from "../src/progress.ts";

describe("ReviewProgressPresenter", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-07-13T00:00:00Z"));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("animates elapsed status and renders stage counts", () => {
		const setWidget = vi.fn();
		const setStatus = vi.fn();
		const presenter = new ReviewProgressPresenter(
			{ setWidget, setStatus },
			vi.fn(),
		);
		presenter.handle({ type: "stage", stage: "reviewers", total: 5 });
		presenter.handle({ type: "reviewer-complete", completed: 3, total: 5 });
		const initial = setStatus.mock.calls.at(-1)?.[1] as string;
		expect(initial).toContain("Running independent reviewers 3/5");
		expect(initial).toContain("0s");

		vi.advanceTimersByTime(1200);
		const animated = setStatus.mock.calls.at(-1)?.[1] as string;
		expect(animated).not.toBe(initial);
		expect(animated).toContain("1s");
		expect(setWidget.mock.calls.at(-1)?.[2]).toEqual({
			placement: "aboveEditor",
		});
		presenter.dispose();
	});

	it("writes only structured milestone messages", () => {
		const writeMessage = vi.fn();
		const presenter = new ReviewProgressPresenter(
			{ setWidget: vi.fn(), setStatus: vi.fn() },
			writeMessage,
		);
		presenter.handle({ type: "stage", stage: "triage" });
		presenter.handle({
			type: "triage-complete",
			review: true,
			reason: "Substantive change",
		});
		presenter.handle({ type: "reviewer-complete", completed: 1, total: 5 });
		presenter.handle({
			type: "reviewers-complete",
			total: 5,
			candidates: 2,
		});
		expect(writeMessage).toHaveBeenCalledTimes(2);
		expect(writeMessage.mock.calls[0][0]).toContain("Triage completed");
		expect(writeMessage.mock.calls[1][0]).toContain("2 candidate findings");
		presenter.dispose();
	});

	it("keeps retained milestone details concise", () => {
		const writeMessage = vi.fn();
		const presenter = new ReviewProgressPresenter(
			{ setWidget: vi.fn(), setStatus: vi.fn() },
			writeMessage,
		);
		presenter.milestone("Task summary completed", ["word ".repeat(500)]);
		const message = writeMessage.mock.calls[0][0] as string;
		expect(message.length).toBeLessThan(900);
		expect(message).toContain("…");
		presenter.dispose();
	});

	it("retains an explicit triage fallback milestone", () => {
		const writeMessage = vi.fn();
		const presenter = new ReviewProgressPresenter(
			{ setWidget: vi.fn(), setStatus: vi.fn() },
			writeMessage,
		);
		presenter.handle({
			type: "triage-fallback",
			reason: "Continuing with review by default.",
		});
		expect(writeMessage).toHaveBeenCalledOnce();
		expect(writeMessage.mock.calls[0][0]).toContain("Triage fallback");
		expect(writeMessage.mock.calls[0][0]).toContain(
			"Continuing with review by default.",
		);
		presenter.dispose();
	});

	it("shows and retains targeted reviewer coverage retries", () => {
		const setStatus = vi.fn();
		const writeMessage = vi.fn();
		const presenter = new ReviewProgressPresenter(
			{ setWidget: vi.fn(), setStatus },
			writeMessage,
		);
		presenter.handle({
			type: "reviewer-coverage-retry",
			reviewer: "bug-review #2",
			missing: 2,
			unexpected: 1,
			incomplete: false,
		});
		expect(setStatus.mock.calls.at(-1)?.[1]).toContain(
			"Retrying coverage · bug-review #2",
		);
		expect(writeMessage.mock.calls[0][0]).toContain(
			"2 missing files, 1 unexpected path",
		);
		presenter.dispose();
	});

	it("shows and retains terminated reviewer recovery retries", () => {
		const setStatus = vi.fn();
		const writeMessage = vi.fn();
		const presenter = new ReviewProgressPresenter(
			{ setWidget: vi.fn(), setStatus },
			writeMessage,
		);
		presenter.handle({
			type: "reviewer-recovery-retry",
			reviewer: "bug-review #2",
			attempt: 2,
		});
		expect(setStatus.mock.calls.at(-1)?.[1]).toContain(
			"Recovering reviewer · bug-review #2",
		);
		expect(writeMessage.mock.calls[0][0]).toContain("bug-review #2");
		expect(writeMessage.mock.calls[0][0]).toContain("attempt 2");
		presenter.dispose();
	});

	it("cleans up idempotently and tolerates UI failures", () => {
		const setWidget = vi.fn(() => {
			throw new Error("widget unavailable");
		});
		const setStatus = vi.fn(() => {
			throw new Error("status unavailable");
		});
		const presenter = new ReviewProgressPresenter(
			{ setWidget, setStatus },
			() => {
				throw new Error("message unavailable");
			},
		);
		expect(() =>
			presenter.milestone("Still safe", ["No interruption"]),
		).not.toThrow();
		expect(() => presenter.dispose()).not.toThrow();
		const callsAfterDispose = setStatus.mock.calls.length;
		presenter.dispose();
		vi.advanceTimersByTime(2000);
		expect(setStatus).toHaveBeenCalledTimes(callsAfterDispose);
	});
});
