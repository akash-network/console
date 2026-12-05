import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { CreateLogger } from "@src/core";
import type { TxService } from "@src/core/services/tx/tx.service";
import { envSchema } from "@src/feedback/config/env.config";
import {
  buildConversationClassificationMessages,
  buildSubmissionClassificationMessages,
  FEEDBACK_CLASSIFICATION_SCHEMA,
  type FeedbackClassification
} from "@src/feedback/lib/feedback-classification-prompt/feedback-classification-prompt";
import type { AssistantConversationRepository } from "@src/feedback/repositories/assistant-conversation/assistant-conversation.repository";
import type { AssistantMessageOutput, AssistantMessageRepository } from "@src/feedback/repositories/assistant-message/assistant-message.repository";
import type {
  AssistantProblemReportOutput,
  AssistantProblemReportRepository
} from "@src/feedback/repositories/assistant-problem-report/assistant-problem-report.repository";
import type { FeedbackSubmissionRepository } from "@src/feedback/repositories/feedback-submission/feedback-submission.repository";
import type { FeedbackThemeRepository } from "@src/feedback/repositories/feedback-theme/feedback-theme.repository";
import { type AkashMlClient, AkashMlOutputError } from "@src/feedback/services/akashml-client/akashml.client";
import type { FeedbackJevClassifierService } from "@src/feedback/services/feedback-jev-classifier/feedback-jev-classifier.service";
import type { FeedbackThemeAssignmentService } from "@src/feedback/services/feedback-theme-assignment/feedback-theme-assignment.service";
import type { FeedbackThemeScoreService } from "@src/feedback/services/feedback-theme-score/feedback-theme-score.service";
import { TypeSafeOutputError } from "@src/feedback/services/typesafe-client/typesafe.client";
import { FeedbackClassificationService, MAX_CLASSIFICATION_ATTEMPTS } from "./feedback-classification.service";

import { createAssistantConversation } from "@test/seeders/assistant-conversation.seeder";
import { createAssistantProblemReport } from "@test/seeders/assistant-problem-report.seeder";
import { createFeedbackSubmission } from "@test/seeders/feedback-submission.seeder";

const CLASSIFICATION: FeedbackClassification = { type: "bug", summary: "Logs page stays empty", sentimentScore: -0.5, endedStuck: true };

describe(FeedbackClassificationService.name, () => {
  describe("classifySubmission", () => {
    it("classifies a submission with the model, files it under its theme, and recounts and rescores that theme", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load", rating: 2 });
      const { service, akashMlClient, feedbackSubmissionRepository, feedbackThemeAssignmentService, feedbackThemeRepository, feedbackThemeScoreService } =
        setup({ submission });
      feedbackThemeAssignmentService.findMatch.mockResolvedValue({ themeId: "theme-1" });
      feedbackThemeAssignmentService.themeIdFor.mockResolvedValue("theme-2");

      await service.classifySubmission(submission.id);

      expect(akashMlClient.completeJson).toHaveBeenCalledWith({
        model: "classifier-model",
        messages: buildSubmissionClassificationMessages(submission),
        schema: FEEDBACK_CLASSIFICATION_SCHEMA,
        temperature: 0
      });
      expect(feedbackThemeAssignmentService.findMatch).toHaveBeenCalledWith({ type: "bug", summary: "Logs page stays empty" });
      expect(feedbackThemeAssignmentService.themeIdFor).toHaveBeenCalledWith({ themeId: "theme-1" }, { type: "bug", summary: "Logs page stays empty" });
      expect(feedbackSubmissionRepository.updateById).toHaveBeenCalledWith(submission.id, {
        classificationType: "bug",
        classificationSummary: "Logs page stays empty",
        sentimentScore: -0.5,
        endedStuck: true,
        classifiedAt: expect.any(Date),
        themeId: "theme-2"
      });
      expect(feedbackThemeRepository.refreshCounts).toHaveBeenCalledWith(["theme-2"]);
      expect(feedbackThemeScoreService.rescore).toHaveBeenCalledWith(["theme-2"]);
    });

    it("writes the classification, theme and counts in one transaction after the model calls", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, txService, akashMlClient, feedbackThemeAssignmentService, feedbackSubmissionRepository, feedbackThemeScoreService } = setup({
        submission
      });
      feedbackThemeAssignmentService.findMatch.mockResolvedValue({ title: "Logs", summary: "Logs" });
      feedbackThemeAssignmentService.themeIdFor.mockResolvedValue("theme-1");
      txService.transaction.mockImplementation(async cb => {
        expect(akashMlClient.completeJson).toHaveBeenCalled();
        expect(feedbackThemeAssignmentService.findMatch).toHaveBeenCalled();
        expect(feedbackSubmissionRepository.updateById).not.toHaveBeenCalled();
        const result = await cb();
        expect(feedbackThemeScoreService.rescore).toHaveBeenCalled();
        return result;
      });

      await service.classifySubmission(submission.id);

      expect(txService.transaction).toHaveBeenCalledTimes(1);
    });

    it.each([
      { name: "a non-actionable item", classification: { ...CLASSIFICATION, type: null } },
      { name: "an item without a summary", classification: { ...CLASSIFICATION, summary: null } }
    ])("stores $name without a theme", async ({ classification }) => {
      const submission = createFeedbackSubmission({ message: "great product" });
      const { service, akashMlClient, feedbackSubmissionRepository, feedbackThemeAssignmentService, feedbackThemeRepository, feedbackThemeScoreService } =
        setup({ submission });
      akashMlClient.completeJson.mockResolvedValue(classification);

      await service.classifySubmission(submission.id);

      expect(feedbackThemeAssignmentService.findMatch).not.toHaveBeenCalled();
      expect(feedbackThemeAssignmentService.themeIdFor).not.toHaveBeenCalled();
      expect(feedbackSubmissionRepository.updateById).toHaveBeenCalledWith(submission.id, expect.objectContaining({ themeId: null }));
      expect(feedbackThemeRepository.refreshCounts).not.toHaveBeenCalled();
      expect(feedbackThemeScoreService.rescore).not.toHaveBeenCalled();
    });

    it("classifies a bare rating from the rating alone, even without a model", async () => {
      const submission = createFeedbackSubmission({ message: null, rating: 5, context: { isTrialing: false } });
      const { service, akashMlClient, feedbackSubmissionRepository } = setup({ submission, isAvailable: false });

      await service.classifySubmission(submission.id);

      expect(akashMlClient.completeJson).not.toHaveBeenCalled();
      expect(feedbackSubmissionRepository.updateById).toHaveBeenCalledWith(submission.id, {
        classificationType: null,
        classificationSummary: null,
        sentimentScore: 1,
        endedStuck: null,
        classifiedAt: expect.any(Date),
        themeId: null
      });
    });

    it("classifies a failure reason left without a message", async () => {
      const submission = createFeedbackSubmission({ message: null, context: { isTrialing: true, failureReason: "no bids" } });
      const { service, akashMlClient } = setup({ submission });

      await service.classifySubmission(submission.id);

      expect(akashMlClient.completeJson).toHaveBeenCalled();
    });

    it("leaves a submission with text unclassified and says so when the model is unavailable", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, akashMlClient, feedbackSubmissionRepository, logger } = setup({ submission, isAvailable: false });

      await service.classifySubmission(submission.id);

      expect(akashMlClient.completeJson).not.toHaveBeenCalled();
      expect(feedbackSubmissionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "FEEDBACK_CLASSIFICATION_DEFERRED", reason: "model_unavailable", feedbackSubmissionId: submission.id });
    });

    it.each([
      { name: "a deleted submission", submission: undefined },
      { name: "a dismissed prompt", submission: createFeedbackSubmission({ dismissed: true, message: "x" }) },
      { name: "a classified submission", submission: createFeedbackSubmission({ classifiedAt: new Date(), message: "x" }) },
      { name: "a submission given up on", submission: createFeedbackSubmission({ classificationFailedAt: new Date(), message: "x" }) }
    ])("skips $name", async ({ submission }) => {
      const { service, akashMlClient, feedbackSubmissionRepository } = setup({ submission });

      await service.classifySubmission(submission?.id ?? "missing");

      expect(akashMlClient.completeJson).not.toHaveBeenCalled();
      expect(feedbackSubmissionRepository.updateById).not.toHaveBeenCalled();
    });

    it("stores nothing when the model fails, so the job retries", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, akashMlClient, feedbackSubmissionRepository } = setup({ submission });
      akashMlClient.completeJson.mockRejectedValue(new Error("AkashML answered 503"));

      await expect(service.classifySubmission(submission.id)).rejects.toThrow("AkashML answered 503");
      expect(feedbackSubmissionRepository.updateById).not.toHaveBeenCalled();
      expect(feedbackSubmissionRepository.recordFailedClassification).not.toHaveBeenCalled();
    });

    it("counts an unusable answer against the submission and fails so the job retries", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, akashMlClient, feedbackSubmissionRepository, logger } = setup({ submission });
      const unusable = new AkashMlOutputError("AkashML answered with malformed JSON");
      akashMlClient.completeJson.mockRejectedValue(unusable);
      feedbackSubmissionRepository.recordFailedClassification.mockResolvedValue({ attempts: 2, abandoned: false });

      await expect(service.classifySubmission(submission.id)).rejects.toBe(unusable);
      expect(feedbackSubmissionRepository.recordFailedClassification).toHaveBeenCalledWith(submission.id, MAX_CLASSIFICATION_ATTEMPTS);
      expect(feedbackSubmissionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("counts an unusable theme match against the submission", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, feedbackThemeAssignmentService, feedbackSubmissionRepository } = setup({ submission });
      feedbackThemeAssignmentService.findMatch.mockRejectedValue(new AkashMlOutputError("AkashML answered outside the schema: themeKey"));
      feedbackSubmissionRepository.recordFailedClassification.mockResolvedValue({ attempts: 1, abandoned: false });

      await expect(service.classifySubmission(submission.id)).rejects.toThrow("outside the schema");
      expect(feedbackSubmissionRepository.recordFailedClassification).toHaveBeenCalled();
    });

    it("gives up on a submission that used its last attempt and says so", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, akashMlClient, feedbackSubmissionRepository, logger } = setup({ submission });
      akashMlClient.completeJson.mockRejectedValue(new AkashMlOutputError("AkashML answered with malformed JSON"));
      feedbackSubmissionRepository.recordFailedClassification.mockResolvedValue({ attempts: MAX_CLASSIFICATION_ATTEMPTS, abandoned: true });

      await service.classifySubmission(submission.id);

      expect(feedbackSubmissionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({
        event: "FEEDBACK_CLASSIFICATION_ABANDONED",
        feedbackSubmissionId: submission.id,
        attempts: MAX_CLASSIFICATION_ATTEMPTS,
        reason: "AkashML answered with malformed JSON"
      });
    });

    describe("when Jev is the configured engine", () => {
      it("classifies with Jev and stores its result under the matched theme", async () => {
        const submission = createFeedbackSubmission({ message: "logs never load", rating: 2 });
        const match = { item: { type: "bug" as const, summary: "Logs page stays empty" }, theme: { themeId: "theme-1" } };
        const { service, akashMlClient, feedbackJevClassifierService, feedbackThemeAssignmentService, feedbackSubmissionRepository } = setup({
          submission,
          engine: "jev"
        });
        feedbackJevClassifierService.classify.mockResolvedValue({ classification: CLASSIFICATION, match });
        feedbackThemeAssignmentService.themeIdFor.mockResolvedValue("theme-1");

        await service.classifySubmission(submission.id);

        expect(feedbackJevClassifierService.classify).toHaveBeenCalledWith({ submission }, { feedbackSubmissionId: submission.id });
        expect(akashMlClient.completeJson).not.toHaveBeenCalled();
        expect(feedbackThemeAssignmentService.findMatch).not.toHaveBeenCalled();
        expect(feedbackThemeAssignmentService.themeIdFor).toHaveBeenCalledWith(match.theme, match.item);
        expect(feedbackSubmissionRepository.updateById).toHaveBeenCalledWith(
          submission.id,
          expect.objectContaining({ classificationType: "bug", themeId: "theme-1" })
        );
      });

      it("falls back to AkashML and warns when no TypeSafe key is configured", async () => {
        const submission = createFeedbackSubmission({ message: "logs never load" });
        const { service, akashMlClient, feedbackJevClassifierService, logger } = setup({ submission, engine: "jev", isJevAvailable: false });

        await service.classifySubmission(submission.id);

        expect(feedbackJevClassifierService.classify).not.toHaveBeenCalled();
        expect(akashMlClient.completeJson).toHaveBeenCalledWith(expect.objectContaining({ messages: buildSubmissionClassificationMessages(submission) }));
        expect(logger.warn).toHaveBeenCalledWith({
          event: "FEEDBACK_CLASSIFIER_ENGINE_FALLBACK",
          engine: "jev",
          fallback: "akashml",
          reason: "typesafe_unavailable",
          feedbackSubmissionId: submission.id
        });
      });

      it("counts an unusable Jev answer against the submission", async () => {
        const submission = createFeedbackSubmission({ message: "logs never load" });
        const { service, feedbackJevClassifierService, feedbackSubmissionRepository } = setup({ submission, engine: "jev" });
        const unusable = new TypeSafeOutputError("TypeSafe left questions unanswered: sentiment");
        feedbackJevClassifierService.classify.mockRejectedValue(unusable);
        feedbackSubmissionRepository.recordFailedClassification.mockResolvedValue({ attempts: 1, abandoned: false });

        await expect(service.classifySubmission(submission.id)).rejects.toBe(unusable);
        expect(feedbackSubmissionRepository.recordFailedClassification).toHaveBeenCalledWith(submission.id, MAX_CLASSIFICATION_ATTEMPTS);
      });
    });

    it("uses AkashML by default even when Jev is available", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, akashMlClient, feedbackJevClassifierService, logger } = setup({ submission });

      await service.classifySubmission(submission.id);

      expect(akashMlClient.completeJson).toHaveBeenCalled();
      expect(feedbackJevClassifierService.classify).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("stops quietly when the submission was deleted while the model answered", async () => {
      const submission = createFeedbackSubmission({ message: "logs never load" });
      const { service, akashMlClient, feedbackSubmissionRepository, logger } = setup({ submission });
      akashMlClient.completeJson.mockRejectedValue(new AkashMlOutputError("AkashML answered with malformed JSON"));
      feedbackSubmissionRepository.recordFailedClassification.mockResolvedValue(undefined);

      await service.classifySubmission(submission.id);

      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe("classifyConversation", () => {
    it("classifies a conversation from its messages and files it under its theme", async () => {
      const conversation = createAssistantConversation({ status: "unresolved" });
      const messages = [message("user", "why no bids"), message("assistant", "check the price")];
      const { service, akashMlClient, assistantConversationRepository, assistantMessageRepository, feedbackThemeAssignmentService } = setup({
        conversation,
        messages
      });
      feedbackThemeAssignmentService.findMatch.mockResolvedValue({ themeId: "theme-1" });
      feedbackThemeAssignmentService.themeIdFor.mockResolvedValue("theme-1");

      await service.classifyConversation(conversation.id);

      expect(assistantMessageRepository.findAllOf).toHaveBeenCalledWith(conversation.id);
      expect(akashMlClient.completeJson).toHaveBeenCalledWith({
        model: "classifier-model",
        messages: buildConversationClassificationMessages({ ...conversation, messages }),
        schema: FEEDBACK_CLASSIFICATION_SCHEMA,
        temperature: 0
      });
      expect(assistantConversationRepository.updateById).toHaveBeenCalledWith(conversation.id, {
        classificationType: "bug",
        classificationSummary: "Logs page stays empty",
        sentimentScore: -0.5,
        endedStuck: true,
        classifiedAt: expect.any(Date),
        themeId: "theme-1"
      });
    });

    it("classifies a conversation with Jev from its messages when Jev is the configured engine", async () => {
      const conversation = createAssistantConversation({ status: "unresolved" });
      const messages = [message("user", "why no bids"), message("assistant", "check the price")];
      const { service, feedbackJevClassifierService } = setup({ conversation, messages, engine: "jev" });

      await service.classifyConversation(conversation.id);

      expect(feedbackJevClassifierService.classify).toHaveBeenCalledWith({ conversation: { ...conversation, messages } }, { conversationId: conversation.id });
    });

    it("settles a conversation where the user never wrote without asking the model", async () => {
      const conversation = createAssistantConversation();
      const { service, akashMlClient, assistantConversationRepository } = setup({ conversation, messages: [message("assistant", "hi")] });

      await service.classifyConversation(conversation.id);

      expect(akashMlClient.completeJson).not.toHaveBeenCalled();
      expect(assistantConversationRepository.updateById).toHaveBeenCalledWith(conversation.id, {
        classificationType: null,
        classificationSummary: null,
        sentimentScore: 0,
        endedStuck: null,
        classifiedAt: expect.any(Date),
        themeId: null
      });
    });

    it("counts an unusable answer against the conversation and gives up after the last attempt", async () => {
      const conversation = createAssistantConversation();
      const { service, akashMlClient, assistantConversationRepository, logger } = setup({ conversation, messages: [message("user", "help")] });
      akashMlClient.completeJson.mockRejectedValue(new AkashMlOutputError("AkashML answered without a JSON object"));
      assistantConversationRepository.recordFailedClassification.mockResolvedValue({ attempts: MAX_CLASSIFICATION_ATTEMPTS, abandoned: true });

      await service.classifyConversation(conversation.id);

      expect(assistantConversationRepository.recordFailedClassification).toHaveBeenCalledWith(conversation.id, MAX_CLASSIFICATION_ATTEMPTS);
      expect(logger.warn).toHaveBeenCalledWith({
        event: "FEEDBACK_CLASSIFICATION_ABANDONED",
        conversationId: conversation.id,
        attempts: MAX_CLASSIFICATION_ATTEMPTS,
        reason: "AkashML answered without a JSON object"
      });
    });

    it("defers a conversation while the model is unavailable", async () => {
      const conversation = createAssistantConversation();
      const { service, assistantMessageRepository, logger } = setup({ conversation, isAvailable: false });

      await service.classifyConversation(conversation.id);

      expect(assistantMessageRepository.findAllOf).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "FEEDBACK_CLASSIFICATION_DEFERRED", reason: "model_unavailable", conversationId: conversation.id });
    });

    it.each([
      { name: "a deleted conversation", conversation: undefined },
      { name: "a classified conversation", conversation: createAssistantConversation({ classifiedAt: new Date() }) },
      { name: "a conversation given up on", conversation: createAssistantConversation({ classificationFailedAt: new Date() }) }
    ])("skips $name", async ({ conversation }) => {
      const { service, assistantMessageRepository, akashMlClient } = setup({ conversation });

      await service.classifyConversation(conversation?.id ?? "missing");

      expect(assistantMessageRepository.findAllOf).not.toHaveBeenCalled();
      expect(akashMlClient.completeJson).not.toHaveBeenCalled();
    });

    function message(role: AssistantMessageOutput["role"], content: string): AssistantMessageOutput {
      return { id: crypto.randomUUID(), conversationId: "c", role, content, toolName: null, toolPayload: null, createdAt: new Date() };
    }
  });

  describe("classifyProblemReport", () => {
    it("classifies an unstored conversation's report from its transcript and its note, and files it under its theme", async () => {
      const problemReport = createAssistantProblemReport({
        note: "The answer named a GPU nobody offers",
        transcript: [
          { role: "user", content: "why no bids" },
          { role: "assistant", content: "pick an H200" }
        ]
      });
      const { service, akashMlClient, assistantMessageRepository, assistantProblemReportRepository, feedbackThemeAssignmentService, feedbackThemeRepository } =
        setup({ problemReport });
      feedbackThemeAssignmentService.findMatch.mockResolvedValue({ themeId: "theme-1" });
      feedbackThemeAssignmentService.themeIdFor.mockResolvedValue("theme-1");

      await service.classifyProblemReport(problemReport.id);

      expect(assistantMessageRepository.findAllOf).not.toHaveBeenCalled();
      expect(akashMlClient.completeJson).toHaveBeenCalledWith({
        model: "classifier-model",
        messages: buildConversationClassificationMessages({
          status: "unresolved",
          resolvedByUser: null,
          context: { isTrialing: null },
          messages: [
            { role: "user", content: "why no bids" },
            { role: "assistant", content: "pick an H200" }
          ],
          problemReportNote: "The answer named a GPU nobody offers"
        }),
        schema: FEEDBACK_CLASSIFICATION_SCHEMA,
        temperature: 0
      });
      expect(assistantProblemReportRepository.updateById).toHaveBeenCalledWith(problemReport.id, {
        classificationType: "bug",
        classificationSummary: "Logs page stays empty",
        sentimentScore: -0.5,
        endedStuck: true,
        classifiedAt: expect.any(Date),
        themeId: "theme-1"
      });
      expect(feedbackThemeRepository.refreshCounts).toHaveBeenCalledWith(["theme-1"]);
    });

    it("reads a stored conversation's report from the stored messages", async () => {
      const problemReport = createAssistantProblemReport({ transcript: null });
      const messages = [storedMessage("user", "why no bids"), storedMessage("assistant", "check the price")];
      const { service, akashMlClient, assistantMessageRepository } = setup({ problemReport, messages });

      await service.classifyProblemReport(problemReport.id);

      expect(assistantMessageRepository.findAllOf).toHaveBeenCalledWith(problemReport.conversationId);
      expect(akashMlClient.completeJson).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: buildConversationClassificationMessages({ status: "unresolved", resolvedByUser: null, context: { isTrialing: null }, messages })
        })
      );
    });

    it("hands Jev the note apart from the messages, so an answered conversation does not read as unanswered", async () => {
      const transcript = [
        { role: "user" as const, content: "why no bids" },
        { role: "assistant" as const, content: "pick an H200" }
      ];
      const problemReport = createAssistantProblemReport({ note: "The answer was misleading", transcript });
      const { service, feedbackJevClassifierService } = setup({ problemReport, engine: "jev" });
      feedbackJevClassifierService.classify.mockResolvedValue({ classification: CLASSIFICATION, match: null });

      await service.classifyProblemReport(problemReport.id);

      expect(feedbackJevClassifierService.classify).toHaveBeenCalledWith(
        {
          conversation: {
            status: "unresolved",
            resolvedByUser: null,
            context: { isTrialing: null },
            messages: transcript,
            problemReportNote: "The answer was misleading"
          }
        },
        { problemReportId: problemReport.id }
      );
    });

    it("asks the model about a report whose only user text is its note", async () => {
      const problemReport = createAssistantProblemReport({ note: "wrong answer", transcript: [{ role: "assistant", content: "hi" }] });
      const { service, akashMlClient } = setup({ problemReport });

      await service.classifyProblemReport(problemReport.id);

      expect(akashMlClient.completeJson).toHaveBeenCalledTimes(1);
    });

    it("settles a report holding no user text without asking the model", async () => {
      const problemReport = createAssistantProblemReport({ transcript: [{ role: "assistant", content: "hi" }] });
      const { service, akashMlClient, assistantProblemReportRepository } = setup({ problemReport });

      await service.classifyProblemReport(problemReport.id);

      expect(akashMlClient.completeJson).not.toHaveBeenCalled();
      expect(assistantProblemReportRepository.updateById).toHaveBeenCalledWith(problemReport.id, {
        classificationType: null,
        classificationSummary: null,
        sentimentScore: 0,
        endedStuck: null,
        classifiedAt: expect.any(Date),
        themeId: null
      });
    });

    it("counts an unusable answer against the report", async () => {
      const problemReport = createAssistantProblemReport({ note: "wrong answer", transcript: [] });
      const { service, akashMlClient, assistantProblemReportRepository } = setup({ problemReport });
      akashMlClient.completeJson.mockRejectedValue(new AkashMlOutputError("AkashML answered without a JSON object"));
      assistantProblemReportRepository.recordFailedClassification.mockResolvedValue({ attempts: MAX_CLASSIFICATION_ATTEMPTS, abandoned: true });

      await service.classifyProblemReport(problemReport.id);

      expect(assistantProblemReportRepository.recordFailedClassification).toHaveBeenCalledWith(problemReport.id, MAX_CLASSIFICATION_ATTEMPTS);
    });

    it("defers a report while the model is unavailable", async () => {
      const problemReport = createAssistantProblemReport({ note: "wrong answer" });
      const { service, assistantMessageRepository, logger } = setup({ problemReport, isAvailable: false });

      await service.classifyProblemReport(problemReport.id);

      expect(assistantMessageRepository.findAllOf).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "FEEDBACK_CLASSIFICATION_DEFERRED", reason: "model_unavailable", problemReportId: problemReport.id });
    });

    it.each([
      { name: "a deleted report", problemReport: undefined },
      { name: "a classified report", problemReport: createAssistantProblemReport({ classifiedAt: new Date() }) },
      { name: "a report given up on", problemReport: createAssistantProblemReport({ classificationFailedAt: new Date() }) }
    ])("skips $name", async ({ problemReport }) => {
      const { service, assistantMessageRepository, akashMlClient, logger } = setup({ problemReport });

      await service.classifyProblemReport(problemReport?.id ?? "missing");

      expect(assistantMessageRepository.findAllOf).not.toHaveBeenCalled();
      expect(akashMlClient.completeJson).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
    });

    function storedMessage(role: AssistantMessageOutput["role"], content: string): AssistantMessageOutput {
      return { id: crypto.randomUUID(), conversationId: "c", role, content, toolName: null, toolPayload: null, createdAt: new Date() };
    }
  });

  function setup(input: {
    submission?: ReturnType<typeof createFeedbackSubmission>;
    conversation?: ReturnType<typeof createAssistantConversation>;
    messages?: AssistantMessageOutput[];
    problemReport?: AssistantProblemReportOutput;
    isAvailable?: boolean;
    engine?: "akashml" | "jev";
    isJevAvailable?: boolean;
  }) {
    const feedbackSubmissionRepository = mock<FeedbackSubmissionRepository>();
    feedbackSubmissionRepository.findById.mockResolvedValue(input.submission);
    const assistantConversationRepository = mock<AssistantConversationRepository>();
    assistantConversationRepository.findById.mockResolvedValue(input.conversation);
    const assistantMessageRepository = mock<AssistantMessageRepository>();
    assistantMessageRepository.findAllOf.mockResolvedValue(input.messages ?? []);
    const assistantProblemReportRepository = mock<AssistantProblemReportRepository>();
    assistantProblemReportRepository.findById.mockResolvedValue(input.problemReport);
    const feedbackThemeRepository = mock<FeedbackThemeRepository>();
    const feedbackThemeAssignmentService = mock<FeedbackThemeAssignmentService>();
    const feedbackThemeScoreService = mock<FeedbackThemeScoreService>();
    const feedbackJevClassifierService = mock<FeedbackJevClassifierService>();
    feedbackJevClassifierService.isAvailable.mockReturnValue(input.isJevAvailable ?? true);
    feedbackJevClassifierService.classify.mockResolvedValue({ classification: CLASSIFICATION, match: null });
    const akashMlClient = mock<AkashMlClient>();
    akashMlClient.isAvailable.mockReturnValue(input.isAvailable ?? true);
    akashMlClient.completeJson.mockResolvedValue(CLASSIFICATION);
    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async cb => await cb());
    const config = envSchema.parse({ FEEDBACK_CLASSIFIER_MODEL: "classifier-model", FEEDBACK_CLASSIFIER_ENGINE: input.engine });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new FeedbackClassificationService(
      feedbackSubmissionRepository,
      assistantConversationRepository,
      assistantMessageRepository,
      assistantProblemReportRepository,
      feedbackThemeRepository,
      feedbackThemeAssignmentService,
      feedbackThemeScoreService,
      feedbackJevClassifierService,
      akashMlClient,
      txService,
      config,
      createLogger
    );

    return {
      service,
      feedbackSubmissionRepository,
      assistantConversationRepository,
      assistantMessageRepository,
      assistantProblemReportRepository,
      feedbackThemeRepository,
      feedbackThemeAssignmentService,
      feedbackThemeScoreService,
      feedbackJevClassifierService,
      akashMlClient,
      txService,
      logger
    };
  }
});
