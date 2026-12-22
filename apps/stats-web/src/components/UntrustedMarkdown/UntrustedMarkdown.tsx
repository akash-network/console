import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import { restoreLineBreaks } from "./restoreLineBreaks";

type ElementProps = { children?: ReactNode; href?: string; src?: string; alt?: string };

/** Images become links, so that opening the page asks no server chosen by the author for anything. */
const COMPONENTS = {
  a: ({ href, children }: ElementProps) => <ExternalLink href={href}>{children}</ExternalLink>,
  img: ({ src, alt }: ElementProps) => <ExternalLink href={src}>{alt ? `Image: ${alt}` : "Image"}</ExternalLink>,
  table: ({ children }: ElementProps) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  )
};

export function UntrustedMarkdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      className="prose prose-sm max-w-none break-words dark:prose-invert prose-headings:font-semibold prose-headings:tracking-[-0.01em] prose-h1:text-xl prose-h2:text-lg prose-blockquote:font-normal prose-blockquote:not-italic prose-code:before:hidden prose-code:after:hidden [&>:first-child]:mt-0"
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeRaw as never, rehypeSanitize]}
      components={COMPONENTS}
    >
      {restoreLineBreaks(children)}
    </ReactMarkdown>
  );
}

function ExternalLink({ href, children }: { href?: string; children?: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  );
}
