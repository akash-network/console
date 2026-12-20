import { z } from "@hono/zod-openapi";

export const GithubInstallationSchema = z.object({
  id: z.string().uuid(),
  accountLogin: z.string(),
  accountType: z.string()
});

export const GithubConnectionResponseSchema = z.object({
  data: z.object({
    isConfigured: z.boolean().openapi({ description: "False in an environment with no GitHub App, where only public repositories can be imported." }),
    installations: z.array(GithubInstallationSchema)
  })
});

export const GithubInstallUrlResponseSchema = z.object({
  data: z.object({ url: z.string().url().openapi({ description: "GitHub's own screen for installing the app and choosing repositories." }) })
});

export const GithubAuthorizeUrlResponseSchema = z.object({
  data: z.object({ url: z.string().url().openapi({ description: "GitHub's own screen for authorizing the app, which always sends the user back." }) })
});

const GithubCodeSchema = z.string().min(1).max(200);
const GithubStateSchema = z.string().min(1).max(2000);

export const CreateGithubAuthorizationRequestSchema = z.object({
  data: z.object({ code: GithubCodeSchema, state: GithubStateSchema })
});

export const GithubAuthorizationResponseSchema = z.object({
  data: z.object({
    installations: z.array(
      z.object({
        accountLogin: z.string(),
        accountType: z.string(),
        connectedId: z
          .string()
          .uuid()
          .nullable()
          .openapi({ description: "The connected GitHub account, when the organization already has this installation." }),
        choice: z.string().openapi({ description: "Connects this installation when sent to the installations endpoint, for a few minutes." })
      })
    )
  })
});

export const ConnectGithubInstallationRequestSchema = z.object({
  data: z.union([
    z.object({
      installationId: z.string().regex(/^\d{1,20}$/),
      code: GithubCodeSchema,
      state: GithubStateSchema
    }),
    z.object({ choice: z.string().min(1).max(2000) })
  ])
});

export const GithubInstallationResponseSchema = z.object({ data: GithubInstallationSchema });

export const GithubInstallationParamsSchema = z.object({ id: z.string().uuid() });

export const ListGithubRepositoriesResponseSchema = z.object({
  data: z.array(z.object({ name: z.string(), isPrivate: z.boolean(), defaultBranch: z.string() }))
});

export type GithubConnectionResponse = z.infer<typeof GithubConnectionResponseSchema>;
export type GithubInstallUrlResponse = z.infer<typeof GithubInstallUrlResponseSchema>;
export type GithubAuthorizeUrlResponse = z.infer<typeof GithubAuthorizeUrlResponseSchema>;
export type CreateGithubAuthorizationRequest = z.infer<typeof CreateGithubAuthorizationRequestSchema>;
export type GithubAuthorizationResponse = z.infer<typeof GithubAuthorizationResponseSchema>;
export type ConnectGithubInstallationRequest = z.infer<typeof ConnectGithubInstallationRequestSchema>;
export type GithubInstallationResponse = z.infer<typeof GithubInstallationResponseSchema>;
export type ListGithubRepositoriesResponse = z.infer<typeof ListGithubRepositoriesResponseSchema>;
