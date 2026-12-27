import type { FontProblemReporter } from './simple-font.ts';

export class GlyphProblems {
  private readonly problems = new Map<number, string>();

  constructor(private readonly reporter: FontProblemReporter) {}

  fail(key: number, message: string): void {
    this.problems.set(key, message);
    this.reporter.report(message);
  }

  reportAgain(key: number): void {
    const problem = this.problems.get(key);
    if (problem !== undefined) this.reporter.report(problem);
  }
}
