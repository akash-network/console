import { z } from "@hono/zod-openapi";

import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { readableLine, readableName, readableText } from "@src/core/lib/readable-text/readable-text";
import { SDL_MAX_LENGTH } from "@src/deployment/config/sdl.config";
import { AskedValuesSchema } from "@src/template-marketplace/lib/asked-values/asked-values.schema";
import {
  MAX_TEMPLATE_CATEGORIES,
  MAX_TEMPLATE_README_LENGTH,
  MAX_TEMPLATE_SUMMARY_LENGTH,
  MAX_TEMPLATE_TITLE_LENGTH,
  TEMPLATE_CATEGORIES,
  TEMPLATE_ICONS
} from "@src/template-marketplace/lib/template-catalog/template-catalog";
import { templateVersionStatusEnum } from "@src/template-marketplace/model-schemas/template-version/template-version.schema";
import { templateModerationStatusEnum, templateVisibilityEnum } from "@src/user/model-schemas/template/template.schema";
import { DeploysSchema, LastDeployedAtSchema, MarketplaceTemplateSchema, MAX_VERSION_NUMBER, TemplateVersionSchema } from "./marketplace-template.schema";

const TemplateSdlSchema = z.string().min(1).max(SDL_MAX_LENGTH);

const ReadmeSchema = readableText(z.string().max(MAX_TEMPLATE_README_LENGTH));

const TitleSchema = readableName(z.string().trim().min(1).max(MAX_TEMPLATE_TITLE_LENGTH));

const SummarySchema = readableLine(z.string().trim().max(MAX_TEMPLATE_SUMMARY_LENGTH));

const IconSchema = z.enum(TEMPLATE_ICONS);

const CategoriesSchema = z
  .array(z.enum(TEMPLATE_CATEGORIES))
  .max(MAX_TEMPLATE_CATEGORIES)
  .refine(categories => new Set(categories).size === categories.length, { message: "Categories must be unique" });

export const CreateUserTemplateRequestSchema = z
  .object({
    data: z
      .object({
        title: TitleSchema,
        summary: SummarySchema.optional(),
        icon: IconSchema.optional(),
        categories: CategoriesSchema.optional(),
        sdl: TemplateSdlSchema.optional().openapi({
          description: "Required unless `copiedFromId` is sent without content, which copies the current version of that template"
        }),
        readme: ReadmeSchema.optional(),
        askedValues: AskedValuesSchema.optional().openapi({ description: "The values the deployer fills in, bound to the SDL's env vars; none when left out" }),
        projectId: z.guid().optional().openapi({ description: "The project to file the template in, required when the caller may write to several" }),
        copiedFromId: z.guid().optional().openapi({
          description: "The template this one was copied from, which the caller must be able to read; it counts as a fork of that template"
        })
      })
      .refine(template => template.sdl !== undefined || template.copiedFromId !== undefined, {
        message: "Send the SDL, or name the template to copy",
        path: ["sdl"]
      })
      .refine(template => template.sdl !== undefined || (template.readme === undefined && template.askedValues === undefined), {
        message: "A copy sent without an SDL takes its readme and asked values from the template it names",
        path: ["sdl"]
      })
  })
  .openapi("CreateUserTemplateRequest");

export const CreateUserTemplateVersionRequestSchema = z
  .object({
    data: z.object({
      sdl: TemplateSdlSchema,
      readme: ReadmeSchema.nullable().optional().openapi({ description: "Omitted keeps the current version's readme, null clears it" }),
      askedValues: AskedValuesSchema,
      baseVersion: z.number().int().positive().max(MAX_VERSION_NUMBER).optional().openapi({
        description:
          "The version this one was edited from, refused with 409 once another version has been saved after it; required once the template has a version"
      })
    })
  })
  .openapi("CreateUserTemplateVersionRequest");

export const UpdateUserTemplateRequestSchema = z
  .object({
    data: z
      .object({
        title: TitleSchema.optional(),
        summary: SummarySchema.nullable().optional().openapi({ description: "Null or blank clears it" }),
        icon: IconSchema.nullable().optional().openapi({ description: "Null shows the default icon" }),
        categories: CategoriesSchema.optional(),
        visibility: z.enum(["private", "organization"]).optional().openapi({ description: "Moving a public template to either clears its public flag" })
      })
      .refine(settings => Object.values(settings).some(value => value !== undefined), { message: "Change at least one setting" })
  })
  .openapi("UpdateUserTemplateRequest");

export const ListUserTemplatesQuerySchema = z.object({
  visibility: z.enum(templateVisibilityEnum.enumValues).optional(),
  projectId: z.guid().optional()
});

export const UserTemplateListItemSchema = z
  .object({
    id: z.guid(),
    title: z.string(),
    summary: z.string().nullable(),
    icon: z.string().nullable(),
    categories: z.array(z.string()),
    visibility: z.enum(templateVisibilityEnum.enumValues),
    isListed: z.boolean(),
    moderationStatus: z.enum(templateModerationStatusEnum.enumValues),
    projectId: z.guid().nullable(),
    copiedFromId: z.guid().nullable(),
    publishedAt: isoDateTime()
      .nullable()
      .openapi({ description: "When the template first went public through the publish checks, kept after it is made private again; null before" }),
    updatedAt: isoDateTime(),
    currentVersion: z
      .object({ version: z.number().int().positive(), status: z.enum(templateVersionStatusEnum.enumValues), createdAt: isoDateTime() })
      .nullable()
      .openapi({ description: "Null on a template an older API pod saved without a version" }),
    latestVersion: z
      .object({ version: z.number().int().positive(), status: z.enum(templateVersionStatusEnum.enumValues) })
      .nullable()
      .openapi({ description: "The newest version saved, whatever its status; null for callers who may not change the template" }),
    lastEditedBy: z.object({ username: z.string() }).nullable().openapi({ description: "Who saved the current version, null when unknown or gone" }),
    canEdit: z.boolean().openapi({ description: "Whether the caller may change the template" }),
    usage: z.object({ deploys: DeploysSchema, lastDeployedAt: LastDeployedAtSchema })
  })
  .openapi("UserTemplateListItem");

export const ListUserTemplatesResponseSchema = z.object({ data: z.array(UserTemplateListItemSchema) }).openapi("ListUserTemplatesResponse");

export const UpdateUserTemplateResponseSchema = z.object({ data: MarketplaceTemplateSchema }).openapi("UpdateUserTemplateResponse");

export const CreateUserTemplateResponseSchema = z.object({ data: MarketplaceTemplateSchema }).openapi("CreateUserTemplateResponse");

export const CreateUserTemplateVersionResponseSchema = z.object({ data: TemplateVersionSchema }).openapi("CreateUserTemplateVersionResponse");

export type CreateUserTemplateRequest = z.infer<typeof CreateUserTemplateRequestSchema>;
export type CreateUserTemplateVersionRequest = z.infer<typeof CreateUserTemplateVersionRequestSchema>;
export type CreateUserTemplateResponse = z.infer<typeof CreateUserTemplateResponseSchema>;
export type CreateUserTemplateVersionResponse = z.infer<typeof CreateUserTemplateVersionResponseSchema>;
export type UpdateUserTemplateRequest = z.infer<typeof UpdateUserTemplateRequestSchema>;
export type UpdateUserTemplateResponse = z.infer<typeof UpdateUserTemplateResponseSchema>;
export type ListUserTemplatesQuery = z.infer<typeof ListUserTemplatesQuerySchema>;
export type ListUserTemplatesResponse = z.infer<typeof ListUserTemplatesResponseSchema>;
