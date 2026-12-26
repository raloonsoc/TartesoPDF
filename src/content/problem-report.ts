export const MAX_REPORTED_PROBLEMS = 100;

export type ProblemRecorder = {
  readonly problems: string[];
  problemCount: number;
};

export function createProblemRecorder(): ProblemRecorder {
  return { problems: [], problemCount: 0 };
}

export function addProblem(recorder: ProblemRecorder, message: string): void {
  recorder.problemCount += 1;
  if (recorder.problems.length < MAX_REPORTED_PROBLEMS) recorder.problems.push(message);
}
