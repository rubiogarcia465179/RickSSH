// Text put into a terminal by the app: pastes, saved commands, paths of uploaded pictures.

/** Would a shell without bracketed paste run (part of) this text at once? It does at every line break. */
export const hasLineBreak = (text: string): boolean => /[\r\n]/.test(text);

/**
 * The text as a terminal sends a paste: line breaks as Enter, wrapped in the bracketed paste marks
 * when the program asked for them. Escape characters are removed, so the text can't end the paste early.
 */
export function asPaste(text: string, bracketed: boolean): string {
  const clean = text.replace(/\r\n?|\n/g, '\r').replace(/\x1b/g, '');
  return bracketed ? `\x1b[200~${clean}\x1b[201~` : clean;
}
