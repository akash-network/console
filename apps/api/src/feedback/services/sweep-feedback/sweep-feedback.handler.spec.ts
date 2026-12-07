import { mock } from "@akashnetwork/dev-config/test/mock";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { subDays, subMinutes } from "date-fns";

import type { CreateLogger } from "@src/core";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { envSchema } from "@src/feedback/config/env.config";
import type { AssistantConversationRepository } from "@src/feedback/repositories/assistant-conversation/assistant-conversation.repository";
import type { AssistantPendingTurnRepository } from "@src/feedback/repositories/assistant-pending-turn/assistant-pending-turn.repository";
import type { AssistantProblemReportRepository } from "@src/feedback/repositories/assistant-problem-report/assistant-problem-report.repository";
import type { AssistantTurnTraceRepository } from "@src/feedback/repositories/assistant-turn-trace/assistant-turn-trace.repository";
import type { FeedbackSubmissionRepository } from "@src/feedback/repositories/feedback-submission/feedback-submission.repository";
import type { AkashMlClient } from "@src/feedback/services/akashml-client/akashml.client";
import { PENDING_TURN_TTL_MS, TURN_TIMEOUT_MS } from "@src/feedback/services/assistant-turn/assistant-turn.service";
import { ClassifyConversation, classifyConversationOptionsFor } from "@src/feedback/services/classify-conversation/classify-conversation.handler";
import { ClassifyFeedback, classifyFeedbackOptionsFor } from "@src/feedback/services/classify-feedback/classify-feedback.handler";
import { ClassifyProblemReport, classifyProblemReportOptionsFor } from "@src/feedback/services/classify-problem-report/classify-problem-report.handler";
import type { FeedbackErasureService } from "@src/feedback/services/feedback-erasure/feedback-erasure.service";
import type { FeedbackThemeScoreService } from "@src/feedback/services/feedback-theme-score/feedback-theme-score.service";
import {
  ABANDONED_TURN_TRACE_MINUTES,
  ASSISTANT_TURN_TRACE_RETENTION_DAYS,
  BACKFILL_BATCH_SIZE,
  RETENTION_BATCH_SIZE,
  SweepFeedback,
  SweepFeedbackHandler,
  sweepFeedbackOptionsFor
} from "./sweep-feedback.handler";

const NOW = new Date("2026-11-04T12:00:00.000Z");

describe(SweepFeedbackHandler.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("accepts the sweep job with one waiting at a time and needs no permission", () => {
    const { handler } = setup();

    expect(handler.accepts).toBe(SweepFeedback);
    expect(handler.policy).toBe("short");
    expect(handler.requiresPermission()).toEqual([]);
  });

  it("queues the next sweep an hour out under one key", () => {
    expect(sweepFeedbackOptionsFor(NOW)).toEqual({ singletonKey: "sweepFeedback", startAfter: "2026-11-04T13:00:00.000Z" });
    expect(new SweepFeedback()).toMatchObject({ name: "SweepFeedback", version: 1, data: {} });
  });

  it("queues the next sweep, the unclassified items, rescores every theme and drops expired assistant turns", async () => {
    vi.useFakeTimers({ now: NOW });
    const {
      handler,
      jobQueueService,
      feedbackSubmissionRepository,
      assistantConversationRepository,
      assistantProblemReportRepository,
      feedbackThemeScoreService,
      assistantPendingTurnRepository,
      logger
    } = setup();
    assistantPendingTurnRepository.deleteExpired.mockResolvedValue(3);
    feedbackSubmissionRepository.findUnclassifiedIds.mockResolvedValue(["s1", "s2"]);
    assistantConversationRepository.findUnclassifiedIds.mockResolvedValue(["c1"]);
    assistantProblemReportRepository.findUnclassifiedIds.mockResolvedValue(["r1"]);
    feedbackThemeScoreService.rescoreAll.mockResolvedValue(7);

    await handler.handle();

    expect(jobQueueService.enqueue.mock.calls).toEqual([
      [new SweepFeedback(), sweepFeedbackOptionsFor(NOW)],
      [new ClassifyFeedback({ feedbackSubmissionId: "s1" }), classifyFeedbackOptionsFor("s1")],
      [new ClassifyFeedback({ feedbackSubmissionId: "s2" }), classifyFeedbackOptionsFor("s2")],
      [new ClassifyConversation({ conversationId: "c1" }), classifyConversationOptionsFor("c1")],
      [new ClassifyProblemReport({ problemReportId: "r1" }), classifyProblemReportOptionsFor("r1")]
    ]);
    expect(assistantProblemReportRepository.findUnclassifiedIds).toHaveBeenCalledWith(BACKFILL_BATCH_SIZE);
    expect(feedbackSubmissionRepository.findUnclassifiedIds).toHaveBeenCalledWith(BACKFILL_BATCH_SIZE);
    expect(assistantConversationRepository.findUnclassifiedIds).toHaveBeenCalledWith(new Date("2026-11-04T11:30:00.000Z"), BACKFILL_BATCH_SIZE);
    expect(feedbackThemeScoreService.rescoreAll).toHaveBeenCalledWith(NOW);
    expect(assistantPendingTurnRepository.deleteExpired).toHaveBeenCalledWith(NOW);
    expect(logger.info).toHaveBeenCalledWith({
      event: "FEEDBACK_SWEPT",
      backfilled: { submissions: 2, conversations: 1, problemReports: 1 },
      rescored: 7,
      expiredPendingTurns: 3,
      deletedConversations: 0,
      deletedSubmissions: 0,
      deletedProblemReports: 0,
      deletedTurnTraces: 0,
      abandonedTurnTraces: 0
    });
  });

  it("deletes turn traces older than 90 days on each sweep", async () => {
    vi.useFakeTimers({ now: NOW });
    const { handler, assistantTurnTraceRepository, logger } = setup({ isAvailable: false });
    assistantTurnTraceRepository.deleteStartedBefore.mockResolvedValue(4);

    await handler.handle();

    expect(ASSISTANT_TURN_TRACE_RETENTION_DAYS).toBe(90);
    expect(assistantTurnTraceRepository.deleteStartedBefore).toHaveBeenCalledWith(subDays(NOW, 90));
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "FEEDBACK_SWEPT", deletedTurnTraces: 4 }));
  });

  it("erases a batch of conversations and feedback past the configured retention on each sweep", async () => {
    vi.useFakeTimers({ now: NOW });
    const { handler, feedbackErasureService, logger } = setup({ isAvailable: false, retentionDays: 30 });
    feedbackErasureService.eraseExpired.mockResolvedValue({ conversations: 5, submissions: 6, problemReports: 7 });

    await handler.handle();

    expect(RETENTION_BATCH_SIZE).toBe(500);
    expect(feedbackErasureService.eraseExpired).toHaveBeenCalledWith(subDays(NOW, 30), RETENTION_BATCH_SIZE);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "FEEDBACK_SWEPT", deletedConversations: 5, deletedSubmissions: 6, deletedProblemReports: 7 })
    );
  });

  it("erases expired items before backfilling and rescoring, so neither works on what retention removes", async () => {
    const { handler, feedbackErasureService, feedbackSubmissionRepository, feedbackThemeScoreService } = setup();

    await handler.handle();

    const erasedAt = feedbackErasureService.eraseExpired.mock.invocationCallOrder[0];
    expect(erasedAt).toBeLessThan(feedbackSubmissionRepository.findUnclassifiedIds.mock.invocationCallOrder[0]);
    expect(erasedAt).toBeLessThan(feedbackThemeScoreService.rescoreAll.mock.invocationCallOrder[0]);
  });

  it("marks turn traces still running after 10 minutes as failed on each sweep", async () => {
    vi.useFakeTimers({ now: NOW });
    const { handler, assistantTurnTraceRepository, logger } = setup({ isAvailable: false });
    assistantTurnTraceRepository.markAbandoned.mockResolvedValue(2);

    await handler.handle();

    expect(ABANDONED_TURN_TRACE_MINUTES * 60_000).toBeGreaterThan(TURN_TIMEOUT_MS + PENDING_TURN_TTL_MS);
    expect(assistantTurnTraceRepository.markAbandoned).toHaveBeenCalledWith(subMinutes(NOW, 10));
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "FEEDBACK_SWEPT", abandonedTurnTraces: 2 }));
  });

  it("only rescores while the model is unavailable", async () => {
    const { handler, jobQueueService, feedbackSubmissionRepository, feedbackThemeScoreService, logger } = setup({ isAvailable: false });
    feedbackThemeScoreService.rescoreAll.mockResolvedValue(2);

    await handler.handle();

    expect(jobQueueService.enqueue).toHaveBeenCalledTimes(1);
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(SweepFeedback), expect.anything());
    expect(feedbackSubmissionRepository.findUnclassifiedIds).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith({
      event: "FEEDBACK_SWEPT",
      backfilled: null,
      rescored: 2,
      expiredPendingTurns: 0,
      deletedConversations: 0,
      deletedSubmissions: 0,
      deletedProblemReports: 0,
      deletedTurnTraces: 0,
      abandonedTurnTraces: 0
    });
  });

  function setup(input: { isAvailable?: boolean; retentionDays?: number } = {}) {
    const jobQueueService = mock<JobQueueService>();
    const feedbackSubmissionRepository = mock<FeedbackSubmissionRepository>();
    feedbackSubmissionRepository.findUnclassifiedIds.mockResolvedValue([]);
    const assistantConversationRepository = mock<AssistantConversationRepository>();
    assistantConversationRepository.findUnclassifiedIds.mockResolvedValue([]);
    const assistantProblemReportRepository = mock<AssistantProblemReportRepository>();
    assistantProblemReportRepository.findUnclassifiedIds.mockResolvedValue([]);
    const akashMlClient = mock<AkashMlClient>();
    akashMlClient.isAvailable.mockReturnValue(input.isAvailable ?? true);
    const feedbackThemeScoreService = mock<FeedbackThemeScoreService>();
    const assistantPendingTurnRepository = mock<AssistantPendingTurnRepository>();
    assistantPendingTurnRepository.deleteExpired.mockResolvedValue(0);
    const assistantTurnTraceRepository = mock<AssistantTurnTraceRepository>();
    assistantTurnTraceRepository.deleteStartedBefore.mockResolvedValue(0);
    assistantTurnTraceRepository.markAbandoned.mockResolvedValue(0);
    const feedbackErasureService = mock<FeedbackErasureService>();
    feedbackErasureService.eraseExpired.mockResolvedValue({ conversations: 0, submissions: 0, problemReports: 0 });
    const config = envSchema.parse({ FEEDBACK_RETENTION_DAYS: input.retentionDays });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const handler = new SweepFeedbackHandler(
      jobQueueService,
      feedbackSubmissionRepository,
      assistantConversationRepository,
      assistantProblemReportRepository,
      akashMlClient,
      feedbackThemeScoreService,
      assistantPendingTurnRepository,
      assistantTurnTraceRepository,
      feedbackErasureService,
      config,
      createLogger
    );

    return {
      handler,
      jobQueueService,
      feedbackSubmissionRepository,
      assistantConversationRepository,
      assistantProblemReportRepository,
      feedbackThemeScoreService,
      assistantPendingTurnRepository,
      assistantTurnTraceRepository,
      feedbackErasureService,
      logger
    };
  }
});
