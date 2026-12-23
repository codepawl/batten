import { describe, expect, test } from "bun:test";
import { formatQuestionAnswer, parseAssistantQuestion } from "./question-parser";

describe("question-parser", () => {
  test("parses Vietnamese multiple-choice question with (Recommended) option", () => {
    const markdown = [
      "Trong V95, mày muốn cấu trúc lượt chẩn đoán trên Kaggle theo hướng nào?",
      "",
      "1. (Recommended) Tách sạch SurvivalPFN trước trên Colab rồi nâng cấp cả 2 nhánh.",
      "2. Cô lập từng nhánh để rõ nguyên nhân hơn.",
      "3. Nộp thẳng Probit đơn để kiểm tra độ nhạy tập ẩn.",
    ].join("\n");

    const parsed = parseAssistantQuestion("node-1", markdown);
    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe("node-1");
    expect(parsed?.multiSelect).toBe(false);
    expect(parsed?.options).toEqual([
      {
        index: 1,
        label: "Tách sạch SurvivalPFN trước trên Colab rồi nâng cấp cả 2 nhánh.",
        recommended: true,
      },
      {
        index: 2,
        label: "Cô lập từng nhánh để rõ nguyên nhân hơn.",
        recommended: false,
      },
      {
        index: 3,
        label: "Nộp thẳng Probit đơn để kiểm tra độ nhạy tập ẩn.",
        recommended: false,
      },
    ]);
  });

  test("parses lettered multi-select questions", () => {
    const markdown = [
      "Which targets should we update? (select all that apply)",
      "A) Desktop app",
      "B) CLI runner",
      "C) Docs site",
    ].join("\n");

    const parsed = parseAssistantQuestion("node-2", markdown);
    expect(parsed?.multiSelect).toBe(true);
    expect(parsed?.options.map((option) => option.label)).toEqual([
      "Desktop app",
      "CLI runner",
      "Docs site",
    ]);
  });

  test("ignores plain numbered summaries and fenced code blocks", () => {
    const summary = [
      "Completed all tasks:",
      "1. Added unit tests.",
      "2. Fixed build script.",
    ].join("\n");
    expect(parseAssistantQuestion("node-3", summary)).toBeNull();

    const codeOnly = [
      "Which snippet works?",
      "```md",
      "1. First item",
      "2. Second item",
      "```",
    ].join("\n");
    expect(parseAssistantQuestion("node-4", codeOnly)).toBeNull();
  });

  test("formats single, noted, Other, and multi-select answers cleanly", () => {
    const prompt = parseAssistantQuestion(
      "node-5",
      "Which option do you prefer?\n1. (Recommended) Fast path\n2. Careful path",
    )!;

    expect(
      formatQuestionAnswer(prompt, {
        selectedIndices: [1],
        notesByIndex: {},
        otherSelected: false,
        otherText: "",
      }),
    ).toBe("Selected option 1: Fast path");

    expect(
      formatQuestionAnswer(prompt, {
        selectedIndices: [1],
        notesByIndex: { 1: "keep seed 42" },
        otherSelected: false,
        otherText: "",
      }),
    ).toBe("Selected option 1: Fast path\nNote: keep seed 42");

    expect(
      formatQuestionAnswer(prompt, {
        selectedIndices: [],
        notesByIndex: { 1: "ignored" },
        otherSelected: true,
        otherText: "Run fold 94 first",
      }),
    ).toBe("Run fold 94 first");

    expect(
      formatQuestionAnswer(
        { ...prompt, multiSelect: true },
        {
          selectedIndices: [1, 2],
          notesByIndex: { 2: "add logs" },
          otherSelected: true,
          otherText: "skip cache",
        },
      ),
    ).toBe(
      "Selected:\n- Option 1: Fast path\n- Option 2: Careful path (Note: add logs)\n- Other: skip cache",
    );
  });
});
