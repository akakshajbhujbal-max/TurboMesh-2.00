/**
 * Questions an agent asks the person while it works ("how big should the map be?").
 *
 * The agent's tool call waits here until the person answers in the chat. Nobody may be at the
 * computer, so the wait has a limit: when it runs out the agent is told to decide for itself and
 * state the assumption, instead of the run hanging for hours.
 */
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { PendingQuestion } from '../shared/types';

export interface AskRequest {
  projectId: string;
  runId: string;
  text: string;
  options: string[];
  /** How long to wait for the person. The default is generous but not endless. */
  timeoutMs?: number;
}

export interface Answer {
  /** False when nobody answered in time. */
  answered: boolean;
  text: string;
}

export const DEFAULT_QUESTION_TIMEOUT_MS = 30 * 60 * 1000;

const NO_ANSWER =
  'Nobody answered in time. Decide this yourself with the most sensible choice for the brief, ' +
  'say in one line which choice you made and why, and continue. Do not ask the same question again.';

interface Waiting {
  question: PendingQuestion;
  settle(answer: Answer): void;
  timer: NodeJS.Timeout;
}

export class QuestionDesk extends EventEmitter {
  private readonly waiting = new Map<string, Waiting>();

  /**
   * Records the question and returns it together with a promise of the answer, so the caller can
   * show the question in the chat before it starts waiting.
   */
  ask(request: AskRequest): { question: PendingQuestion; answer: Promise<Answer> } {
    const timeoutMs = request.timeoutMs ?? DEFAULT_QUESTION_TIMEOUT_MS;
    const id = `q_${randomBytes(8).toString('hex')}`;
    const question: PendingQuestion = {
      id,
      projectId: request.projectId,
      runId: request.runId,
      text: request.text,
      options: request.options,
      askedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + timeoutMs).toISOString(),
    };
    const answer = new Promise<Answer>((resolve) => {
      const finish = (result: Answer) => {
        const entry = this.waiting.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.waiting.delete(id);
        this.emit('changed', request.projectId);
        resolve(result);
      };
      const timer = setTimeout(() => finish({ answered: false, text: NO_ANSWER }), timeoutMs);
      // A pending question must never keep the application alive on its own.
      timer.unref?.();
      this.waiting.set(id, { question, settle: finish, timer });
    });
    this.emit('changed', request.projectId);
    this.emit('asked', question);
    return { question, answer };
  }

  /** The person's reply. Returns false when the question is gone (answered, cancelled or timed out). */
  answer(id: string, text: string): boolean {
    const entry = this.waiting.get(id);
    if (!entry) return false;
    entry.settle({ answered: true, text });
    return true;
  }

  pending(projectId?: string): PendingQuestion[] {
    return [...this.waiting.values()]
      .map((w) => w.question)
      .filter((q) => !projectId || q.projectId === projectId)
      .sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  }

  /** Releases every question of a run that has ended, so its tool call cannot hang. */
  cancelRun(runId: string, reason = 'The run ended before this was answered.'): void {
    for (const entry of [...this.waiting.values()]) {
      if (entry.question.runId === runId) entry.settle({ answered: false, text: reason });
    }
  }
}
