export interface ParsedOutput {
  worklog: string | null;
  answer: string;
}

const start = "[[WORKLOG]]";
const end = "[[/WORKLOG]]";
const answerStart = "[[ANSWER]]";
const answerEnd = "[[/ANSWER]]";
const tags = [start, end, answerStart, answerEnd];

function clean(text: string) {
  return tags.reduce((s, tag) => s.replaceAll(tag, ""), text).trim();
}

export function parseAgentOutput(raw: string, streaming = false): ParsedOutput {
  if (streaming) {
    // A delimiter may span several chunks. Hold just its unfinished suffix.
    for (let length = Math.min(raw.length, end.length - 1); length > 0; length--) {
      if (tags.some((tag) => tag.startsWith(raw.slice(-length)))) {
        raw = raw.slice(0, -length);
        break;
      }
    }
  }

  const notes: string[] = [];
  let text = "";
  let offset = 0;
  let open: number;
  while ((open = raw.indexOf(start, offset)) !== -1) {
    text += raw.slice(offset, open);
    const from = open + start.length;
    const close = raw.indexOf(end, from);
    notes.push(clean(raw.slice(from, close < 0 ? undefined : close)));
    offset = close < 0 ? raw.length : close + end.length;
  }
  text += raw.slice(offset);
  const answer = text.indexOf(answerStart);
  if (answer >= 0) text = text.slice(answer + answerStart.length);
  const close = text.indexOf(answerEnd);
  if (close >= 0) text = text.slice(0, close);
  return { worklog: notes.filter(Boolean).join("\n") || null, answer: clean(text) };
}
