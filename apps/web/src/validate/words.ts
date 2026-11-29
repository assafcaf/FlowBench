/**
 * Core's messages speak the file format; the screen has its own words (content-design F3). Core's
 * text stays as it is (the CLI prints it); this maps the few file words that have a different name
 * on screen, so a fix names a control you can see. Pure; applied where a message is shown.
 */
const TARGET: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' };

const MAP: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  [/scope "compile"/g, '"Baked in"'],
  [/scope "target"/g, '"Per repo"'],
  [/make its "Per repo"/g, 'make it "Per repo"'],
  [/\bset a namespace\b/g, 'set a name prefix'],
  [/\ba namespace\b/g, 'a name prefix'],
  [/\bno max attempts\b/g, 'no Max tries'],
  [/\bwith max attempts\b/g, 'with Max tries'],
  [/\bSet fanOut to\b/g, 'Set Instances at once to'],
  [/\bis not a check or gate\. Pick a check or gate\b/g, 'is not a pass/fail Script or a Gate. Pick a pass/fail Script or a Gate'],
  [/Trigger "([^"]+)" is "called"/g, (_m, n) => `Trigger "${n}" says it runs inside another workflow`],
  [/Make it manual \(a slash command\)/g, 'Make it a Command'],
  [/set it to "exec"/g, 'set it to run through fb.sh dispatch'],
  // T2: the model map lives on the Project page, under each target
  [/is not in the (claude|codex|pi) target's model map/g, (_m, t) => `is not in ${TARGET[t]}'s model map (Project)`],
  [/Add "([^"]+)" to that target's models, or set the agent's models\.(claude|codex|pi)\./g, (_m, a, t) => `Add "${a}" to ${TARGET[t]}'s model map on the Project page, or give the agent its own ${TARGET[t]} model.`],
  // connection ids mean nothing on screen: the row's chips show its ends
  [/\bConnection [A-Za-z][\w-]*\b/g, 'This connection'],
  [/^Step "/g, 'Block "'],
];

export function screenWords(text: string): string {
  let out = text;
  for (const [re, to] of MAP) out = out.replace(re, to as never);
  return out;
}

/** Rule summaries (tooltips) in screen words, without field paths. */
export function ruleWords(summary: string | undefined): string {
  if (!summary) return '';
  return screenWords(summary)
    .replace(/\bdoneWhen\.judgedBy\b/g, 'who judges it')
    .replace(/\bforEach\/fanOut\/join\b/g, 'For each, Instances at once and Join')
    .replace(/\bmaxAttempts\/onExhausted\b/g, 'Max tries and what happens after')
    .replace(/\bmaxAttempts\b/g, 'Max tries')
    .replace(/\bfanOut\b/g, 'Instances at once');
}
