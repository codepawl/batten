import { describe, expect, test } from "bun:test";
import { WIDGET_MAX_QUESTIONS } from "@batten/protocol";
import {
  formatQuestionAnswer,
  formatQuestionAnswerForModel,
  formatQuestionBatchAnswer,
  parseAssistantQuestion,
  parseAssistantQuestionBatch,
} from "./question-parser";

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
    expect(parsed?.allowFreeText).toBe(true);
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
    expect(parsed?.allowFreeText).toBe(true);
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

  test("parses multi-question batches and caps at WIDGET_MAX_QUESTIONS (4)", () => {
    const fiveQuestionsMarkdown = [
      "1. Which storage engine should we use?",
      "A) SQLite",
      "B) Postgres",
      "",
      "2. Which runtime target do you prefer?",
      "1. Bun",
      "2. Node",
      "",
      "3. Which cache layer should we enable? (select all that apply)",
      "A) Memory",
      "B) Disk",
      "",
      "4. Which deploy mode works best?",
      "1. Single binary",
      "2. Container",
      "",
      "5. Which region should be primary?",
      "A) US East",
      "B) EU West",
    ].join("\n");

    const batch = parseAssistantQuestionBatch("node-batch", fiveQuestionsMarkdown);
    expect(batch).toHaveLength(WIDGET_MAX_QUESTIONS);
    expect(batch.every((item) => item.allowFreeText === true)).toBe(true);
    expect(batch[0]?.id).toBe("node-batch#q1");
    expect(batch[0]?.question).toBe("Which storage engine should we use?");
    expect(batch[2]?.multiSelect).toBe(true);
    expect(batch[3]?.question).toBe("Which deploy mode works best?");

    const backwardCompatible = parseAssistantQuestion("node-batch", fiveQuestionsMarkdown);
    expect(backwardCompatible?.id).toBe("node-batch");
    expect(backwardCompatible?.questions).toHaveLength(WIDGET_MAX_QUESTIONS);
  });

  test("formats single, noted, Other, multi-select, and batch answers cleanly", () => {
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

    const batchPrompts = parseAssistantQuestionBatch(
      "node-6",
      [
        "Which storage engine should we use?",
        "1. SQLite",
        "2. Postgres",
        "",
        "Which runtime target do you prefer?",
        "A) Bun",
        "B) Node",
      ].join("\n"),
    );

    expect(
      formatQuestionBatchAnswer(batchPrompts, {
        [batchPrompts[0]!.id]: {
          selectedIndices: [1],
          notesByIndex: {},
          otherSelected: false,
          otherText: "",
        },
        [batchPrompts[1]!.id]: {
          selectedIndices: [],
          notesByIndex: {},
          otherSelected: true,
          otherText: "Deno",
        },
      }),
    ).toBe(
      "Q1 (Which storage engine should we use?): Selected option 1: SQLite\n\nQ2 (Which runtime target do you prefer?): Deno",
    );
  });

  test("detects leading and trailing Recommended, khuyên dùng, and đề xuất tags", () => {
    const markdown = [
      "Chọn hướng nào?",
      "1. Photo Librarian (khuyên dùng)",
      "2. (đề xuất) Local RAG",
      "3. Voice assistant (Recommended)",
      "4. Compiler",
    ].join("\n");

    const parsed = parseAssistantQuestion("node-rec", markdown);
    expect(parsed?.options).toEqual([
      { index: 1, label: "Photo Librarian", recommended: true },
      { index: 2, label: "Local RAG", recommended: true },
      { index: 3, label: "Voice assistant", recommended: true },
      { index: 4, label: "Compiler", recommended: false },
    ]);
  });

  test("combines preset option with Other text and attaches numbered context for model", () => {
    const prompt = parseAssistantQuestion(
      "node-other",
      [
        "M muốn đi hướng nào?",
        "1. (Recommended) Chỉ tìm hiểu",
        "2. Test Git Bash",
        "3. Cài WSL",
        "4. Set Windows Terminal + pwsh 7",
      ].join("\n"),
    )!;

    const combined = formatQuestionAnswer(prompt, {
      selectedIndices: [4],
      notesByIndex: {},
      otherSelected: true,
      otherText: "giống như trên nhưng thêm oh-my-posh",
    });
    expect(combined).toBe(
      "Selected:\n- Option 4: Set Windows Terminal + pwsh 7\n- Other: giống như trên nhưng thêm oh-my-posh",
    );

    const purePresetModel = formatQuestionAnswerForModel(
      [prompt],
      {
        [prompt.id]: {
          selectedIndices: [2],
          notesByIndex: {},
          otherSelected: false,
          otherText: "",
        },
      },
      "Selected option 2: Test Git Bash",
    );
    expect(purePresetModel).toBe("Selected option 2: Test Git Bash");

    const pureOtherModel = formatQuestionAnswerForModel(
      [prompt],
      {
        [prompt.id]: {
          selectedIndices: [],
          notesByIndex: {},
          otherSelected: true,
          otherText: "chọn số 1 và 4",
        },
      },
      "chọn số 1 và 4",
    );
    expect(pureOtherModel).toBe(
      [
        "chọn số 1 và 4",
        "",
        "[Question context]",
        "Options shown to user (M muốn đi hướng nào?):",
        "1. Chỉ tìm hiểu (Recommended)",
        "2. Test Git Bash",
        "3. Cài WSL",
        "4. Set Windows Terminal + pwsh 7",
      ].join("\n"),
    );

    const combinedModel = formatQuestionAnswerForModel(
      [prompt],
      {
        [prompt.id]: {
          selectedIndices: [4],
          notesByIndex: {},
          otherSelected: true,
          otherText: "giống như trên nhưng thêm oh-my-posh",
        },
      },
      combined,
    );
    expect(combinedModel).toContain("[Question context]");
    expect(combinedModel).toContain("4. Set Windows Terminal + pwsh 7");

    const batchPrompts = parseAssistantQuestionBatch(
      "node-batch-other",
      [
        "Which storage?",
        "1. SQLite",
        "2. Postgres",
        "",
        "Which runtime?",
        "A) Bun",
        "B) Node",
      ].join("\n"),
    );
    const batchSelections = {
      [batchPrompts[0]!.id]: {
        selectedIndices: [1],
        notesByIndex: {},
        otherSelected: false,
        otherText: "",
      },
      [batchPrompts[1]!.id]: {
        selectedIndices: [],
        notesByIndex: {},
        otherSelected: true,
        otherText: "giống số 1 nhưng trên Docker",
      },
    };
    const batchFormatted = formatQuestionBatchAnswer(batchPrompts, batchSelections);
    const batchModel = formatQuestionAnswerForModel(
      batchPrompts,
      batchSelections,
      batchFormatted,
    );
    expect(batchModel).not.toContain("Q1 options shown to user");
    expect(batchModel).toContain("Q2 options shown to user (Which runtime?):");
    expect(batchModel).toContain("1. Bun\n2. Node");
  });
});
