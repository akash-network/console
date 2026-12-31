import { useState } from "react";
import { useRouter } from "next/navigation";

import { parseBlockHeight } from "@/lib/blockPages/blockPages";
import { UrlService } from "@/lib/urlUtils";

export function GoToBlockForm() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [isInvalid, setIsInvalid] = useState(false);

  function openBlock(event: React.FormEvent) {
    event.preventDefault();
    const height = parseBlockHeight(text);

    if (height === undefined) {
      setIsInvalid(true);
      return;
    }

    router.push(UrlService.block(height));
  }

  return (
    <form aria-label="Go to a block" onSubmit={openBlock} className="flex flex-wrap items-center gap-2">
      <input
        value={text}
        onChange={event => {
          setText(event.target.value);
          setIsInvalid(false);
        }}
        inputMode="numeric"
        aria-label="Block height"
        aria-invalid={isInvalid}
        placeholder="Go to height"
        className="h-8 w-36 rounded-md border bg-card px-3 font-mono text-xs outline-none placeholder:text-faint focus:border-akash focus:ring-[3px] focus:ring-akash/20"
      />
      <button type="submit" className="h-8 rounded-md border bg-nested px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
        Go
      </button>
      {isInvalid && (
        <p role="alert" className="w-full text-xs text-muted-foreground">
          Enter a block height, such as 30,000,000.
        </p>
      )}
    </form>
  );
}
