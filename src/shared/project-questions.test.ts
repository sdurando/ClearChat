import { expect,it } from "vitest";
import { projectSession } from "../test/project-fixture";
import { projectOpenQuestions,projectQuestionItems,projectQuestionKey } from "./project-state";

it("retains resolved legacy questions after AI omission and lets the user reopen an AI answer", () => {
  const session = projectSession(); session.projectMaintenance = { questions: { [projectQuestionKey("旧问题")]: { text: "旧问题", resolved: true, sources: session.evidence } } };
  expect(projectQuestionItems(session)[0]).toMatchObject({ text: "旧问题", resolved: true, sources: session.evidence });
  session.projectState!.questions = [{ ...session.projectState!.constraints[0], text: "已回答", status: "superseded" }];
  session.projectMaintenance.questions![projectQuestionKey("已回答")] = { text: "已回答", resolved: false };
  expect(projectOpenQuestions(session)).toEqual(["已回答"]);
});
