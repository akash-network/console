/** Some proposals were submitted from a shell with their line breaks typed out as `\n`, which leaves them on one single line. */
export function restoreLineBreaks(text: string) {
  return text.includes("\n") ? text : text.replaceAll("\\n", "\n");
}
