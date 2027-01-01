/** Changes the words a saved document layout shows, and nothing else in it. */

/**
 * A layout is a small program: every word it shows stands in a string, written the way JSON writes one. `change` also
 * hears whether the string is one of a list or a named field, such as a table's cells, rather than on its own.
 */
export function changeLayoutWords(source: string, change: (text: string, inList: boolean) => string): string {
  const inside: string[] = [];
  return source.replace(/"(?:[^"\\]|\\.)*"|[()[\]{}]/g, (written) => {
    if ("([{".includes(written)) inside.push(written);
    if (")]}".includes(written)) inside.pop();
    if (written.length === 1) return written;
    try {
      const text = JSON.parse(written) as string;
      const shown = change(text, inside.at(-1) !== "(" && inside.length > 0);
      return shown === text ? written : JSON.stringify(shown);
    } catch {
      // The renderer also reads strings JSON wouldn't; those stay as the agent wrote them.
      return written;
    }
  });
}
