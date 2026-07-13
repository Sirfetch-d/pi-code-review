import { describe, expect, it } from "vitest";
import { detectReportLanguage } from "../src/language.ts";

describe("detectReportLanguage", () => {
	it("detects predominantly Chinese root instructions", () => {
		expect(
			detectReportLanguage([
				{
					path: "AGENTS.md",
					content: "这是项目开发指南。所有改动必须经过测试，并保持实现简单。",
					appliesTo: ["src/a.ts"],
				},
			]),
		).toBe("zh-CN");
	});

	it("prefers root instructions over scoped instruction language", () => {
		expect(
			detectReportLanguage([
				{
					path: "AGENTS.md",
					content: "Keep changes focused and run all relevant tests.",
					appliesTo: ["src/a.ts"],
				},
				{
					path: "src/AGENTS.md",
					content: "这是局部目录的中文开发说明和测试要求。",
					appliesTo: ["src/a.ts"],
				},
			]),
		).toBe("en");
	});

	it("uses applicable scoped instructions when no root file exists", () => {
		expect(
			detectReportLanguage([
				{
					path: "src/AGENTS.md",
					content: "修改这个目录时，请保持接口向后兼容并运行单元测试。",
					appliesTo: ["src/a.ts"],
				},
			]),
		).toBe("zh-CN");
	});

	it("defaults unsupported or absent languages to English", () => {
		expect(detectReportLanguage([])).toBe("en");
		expect(
			detectReportLanguage([
				{
					path: "AGENTS.md",
					content: "このプロジェクトではテストを実行してください。",
					appliesTo: ["src/a.ts"],
				},
			]),
		).toBe("en");
	});
});
