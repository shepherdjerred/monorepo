import { useState, type ReactElement, type SyntheticEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import type { OperatorInputRequest } from "@shepherdjerred/pr-fleet-controller/src/domain/schemas.ts";
import { z } from "zod";

const ErrorBodySchema = z.object({ error: z.string() });

class OperatorRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "OperatorRequestError";
    this.status = status;
  }
}

type Answer = {
  questionId: string;
  optionId: string | null;
  freeText: string | null;
};

export function OperatorRequest({
  request,
  interactive,
}: {
  request: OperatorInputRequest;
  interactive: boolean;
}): ReactElement {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<string | null>(null);
  const answerRequest = useMutation({
    mutationFn: async (answers: Answer[]) => {
      const response = await fetch(
        `/api/operator-requests/${encodeURIComponent(request.id)}/answer`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestId: request.id, answers }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!response.ok) {
        const body: unknown = await response.json();
        const parsed = ErrorBodySchema.safeParse(body);
        throw new OperatorRequestError(
          parsed.success
            ? parsed.data.error
            : `Answer failed (${String(response.status)})`,
          response.status,
        );
      }
    },
  });
  const submitting = answerRequest.isPending;
  const accepted = answerRequest.isSuccess;
  const error = validation ?? answerRequest.error?.message ?? null;

  const submit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!interactive || submitting || accepted) return;
    const answers = request.questions.map((question) => {
      const freeText = notes[question.id]?.trim() ?? "";
      return {
        questionId: question.id,
        optionId: selected[question.id] ?? null,
        freeText: freeText.length === 0 ? null : freeText,
      };
    });
    if (
      answers.some(
        (answer) => answer.optionId === null && answer.freeText === null,
      )
    ) {
      setValidation("Answer every question with a choice or free text.");
      return;
    }
    setValidation(null);
    answerRequest.mutate(answers);
  };

  return (
    <section className="operator-request">
      <div className="operator-request-head">
        <div>
          <h3>Operator input needed</h3>
          <p>{request.context}</p>
        </div>
        <span className="mono">{request.id}</span>
      </div>
      <form onSubmit={submit}>
        {request.questions.map((question) => (
          <fieldset key={question.id} disabled={!interactive || submitting}>
            <legend>{question.header}</legend>
            <p>{question.question}</p>
            <div className="operator-options">
              {question.options.map((option) => (
                <label key={option.id}>
                  <input
                    type="radio"
                    name={question.id}
                    value={option.id}
                    checked={selected[question.id] === option.id}
                    onChange={() => {
                      setSelected((current) => ({
                        ...current,
                        [question.id]: option.id,
                      }));
                    }}
                  />
                  <span>
                    <strong>
                      {option.label}
                      {option.recommended ? " (Recommended)" : ""}
                    </strong>
                    <small>{option.description}</small>
                  </span>
                </label>
              ))}
            </div>
            <label className="operator-notes">
              Other or additional guidance
              <textarea
                value={notes[question.id] ?? ""}
                onChange={(event) => {
                  setNotes((current) => ({
                    ...current,
                    [question.id]: event.target.value,
                  }));
                }}
              />
            </label>
          </fieldset>
        ))}
        {accepted ? (
          <p className="operator-success">Answer accepted. Requeuing PR…</p>
        ) : null}
        {error === null ? null : <p className="operator-error">{error}</p>}
        <button type="submit" disabled={!interactive || submitting || accepted}>
          {interactive
            ? submitting
              ? "Submitting…"
              : "Submit answer"
            : "Historical view — answers disabled"}
        </button>
      </form>
    </section>
  );
}
