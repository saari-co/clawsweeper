export function trailingHtmlComments(value: string): string[] {
  let end = value.length;
  const trailing: string[] = [];

  while (end > 0) {
    while (end > 0 && /\s/.test(value[end - 1] ?? "")) end -= 1;
    if (end === 0) break;
    if (!value.endsWith("-->", end)) break;

    const commentStart = value.lastIndexOf("<!--", end - 3);
    if (commentStart < 0) break;
    const comment = value.slice(commentStart, end);
    // A later "-->" must not pull an earlier comment and the text between them
    // into one marker. That hides the real verdict attributes.
    if (comment.slice(4, -3).includes("-->")) break;
    trailing.push(comment);
    end = commentStart;
  }

  return trailing.reverse();
}
