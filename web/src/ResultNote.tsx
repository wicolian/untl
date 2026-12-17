import type { ReactNode } from "react";
import type { AppQuestionNote, AppSummaryNote } from "./v2types";
import "./result-note.css";

export function ResultNote({
  note,
  version,
  newer = false,
  children,
}: {
  note: AppSummaryNote | AppQuestionNote;
  version: number;
  newer?: boolean;
  children: ReactNode;
}) {
  if (!newer && note.resultVersion === version) return children;
  const kind = "question" in note ? "answer" : "summary";
  const reason =
    note.resultVersion == null
      ? `We can’t verify which results this ${kind} used.`
      : note.resultVersion > version
        ? `This ${kind} uses newer results than the ones shown here.`
        : `Results changed after this ${kind}.`;
  return (
    <div className="result-note">
      <p>{reason}</p>
      <details>
        <summary>View saved {kind}</summary>
        <div>{children}</div>
      </details>
    </div>
  );
}
