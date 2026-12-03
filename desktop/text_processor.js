/**
 * Voice Dictation Text Processor & Self-Learning Formatter
 * Handles:
 *  - ASR typo & spaced-acronym cleanup
 *  - Spoken numbers, decimals, math operators, dots & file extensions
 *  - Voice formatting commands (new line, new paragraph, heading, bullet, numbered points)
 *  - Structured dictation modes: auto | sentence | numbered | heading | math
 *  - Custom dictionary & self-learning corrections from user edits
 */

const BUILTIN_TYPOS = [
  [/\bcommma\b/gi, 'comma'],
  [/\bfilesles\b/gi, 'files'],
  [/\betc cea\b/gi, 'etc.'],
  [/\bhandon\b/gi, 'hands-on'],
  [/\bAents\b/g, 'Agents'],
  [/\bE X E\b/g, 'EXE'],
  [/\bP D F\b/g, 'PDF'],
  [/\bM D\b/g, 'MD'],
  [/\bU I\b/g, 'UI'],
  [/\bA P I\b/g, 'API'],
  [/\bC S S\b/g, 'CSS'],
  [/\bH T M L\b/g, 'HTML'],
  [/\bJ S O N\b/g, 'JSON'],
  [/\bS Q L\b/g, 'SQL'],
  [/\bU R L\b/g, 'URL'],
  [/\bA I\b/g, 'AI'],
];

const ONES = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};

const TENS = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const FILE_EXTS = new Set([
  'pdf', 'md', 'txt', 'js', 'ts', 'tsx', 'jsx', 'py', 'json', 'html', 'css',
  'exe', 'zip', 'rar', 'png', 'jpg', 'jpeg', 'svg', 'webp', 'mp3', 'mp4',
  'wav', 'csv', 'yml', 'yaml', 'xml', 'env', 'log', 'rs', 'go', 'java',
  'cpp', 'c', 'h', 'sh', 'bat', 'ps1', 'onnx', 'asar', 'dll',
  'com', 'org', 'net', 'io', 'ai', 'dev', 'app', 'co', 'in', 'edu', 'gov',
]);

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse a sequence of English number words (0..999999) into a number string,
 * or return null if not a valid number phrase.
 */
function wordsToNumberValue(tokens) {
  if (!tokens.length) return null;
  let total = 0;
  let current = 0;
  let matched = false;

  for (const raw of tokens) {
    const w = raw.toLowerCase();
    if (w === 'and') continue;
    if (ONES[w] !== undefined) {
      current += ONES[w];
      matched = true;
    } else if (TENS[w] !== undefined) {
      current += TENS[w];
      matched = true;
    } else if (w === 'hundred') {
      current = (current || 1) * 100;
      matched = true;
    } else if (w === 'thousand') {
      total += (current || 1) * 1000;
      current = 0;
      matched = true;
    } else if (w === 'million') {
      total += (current || 1) * 1000000;
      current = 0;
      matched = true;
    } else {
      return null;
    }
  }
  return matched ? total + current : null;
}

const NUM_WORD_RE = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[\s-]+(?:and[\s-]+)?(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*\b/gi;

function replaceNumberWords(text) {
  return text.replace(NUM_WORD_RE, (match) => {
    const tokens = match.trim().split(/[\s-]+/).filter(Boolean);
    // Avoid converting single standalone "one" in normal English prose like "this one" or "one more"
    if (tokens.length === 1 && tokens[0].toLowerCase() === 'one') {
      return match;
    }
    const val = wordsToNumberValue(tokens);
    return val !== null ? String(val) : match;
  });
}

function replaceAllNumberWordsStrict(text) {
  return text.replace(NUM_WORD_RE, (match) => {
    const tokens = match.trim().split(/[\s-]+/).filter(Boolean);
    const val = wordsToNumberValue(tokens);
    return val !== null ? String(val) : match;
  });
}

function applyCustomDictionary(text, dictionary) {
  if (!Array.isArray(dictionary) || dictionary.length === 0) return text;
  let out = text;
  for (const rule of dictionary) {
    if (!rule || rule.enabled === false || !rule.from) continue;
    const flags = rule.caseSensitive ? 'g' : 'gi';
    const pattern = /^\w[\w\s.-]*\w$|^\w$/.test(rule.from.trim())
      ? new RegExp(`\\b${escapeRegExp(rule.from.trim())}\\b`, flags)
      : new RegExp(escapeRegExp(rule.from), flags);
    out = out.replace(pattern, rule.to ?? '');
  }
  return out;
}

function normalizeMathAndDots(text, aggressiveMath = false) {
  let out = text;

  // Fix missing space between word and digit (e.g. "position0" -> "position 0", "dot2" -> "dot 2")
  out = out.replace(/([a-zA-Z])(\d)/g, '$1 $2');
  out = out.replace(/(\d)([a-zA-Z])/g, (m, d, ch) => {
    // Keep ordinals like 1st, 2nd, 3rd, 4th and units like 16kHz, 5s, 2x
    if (/^(st|nd|rd|th|s|ms|k|khz|hz|mb|gb|px|x)$/i.test(ch)) return m;
    return `${d} ${ch}`;
  });

  // Convert number words in explicit decimal/point/dot/math contexts
  const numOrWord = '(?:\\d+|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)';
  const leftNumExpr = `(?:${numOrWord}(?:[\\s-]+${numOrWord})*)`;
  const decimalRe = new RegExp(`\\b(${leftNumExpr})\\s+(?:point|dot)\\s+(${numOrWord}(?:\\s+${numOrWord})*)\\b`, 'gi');
  out = out.replace(decimalRe, (match, left, right) => {
    const lVal = /^\d+$/.test(left) ? left : wordsToNumberValue(left.trim().split(/[\s-]+/));
    if (lVal === null) return match;
    const rTokens = right.trim().split(/\s+/);
    // If right side is single digits spoken one by one (e.g. "one four"), join digits; otherwise convert number
    const allSingleDigits = rTokens.every(t => /^\d$/.test(t) || (ONES[t.toLowerCase()] !== undefined && ONES[t.toLowerCase()] < 10));
    let rStr = '';
    if (allSingleDigits) {
      rStr = rTokens.map(t => (/^\d$/.test(t) ? t : String(ONES[t.toLowerCase()]))).join('');
    } else {
      const rVal = /^\d+$/.test(right) ? right : wordsToNumberValue(rTokens);
      if (rVal === null) return match;
      rStr = String(rVal);
    }
    return `${lVal}.${rStr}`;
  });

  if (aggressiveMath) {
    out = replaceAllNumberWordsStrict(out);
  } else {
    // Convert multi-word numbers and numbers next to math operators
    out = replaceNumberWords(out);
    out = out.replace(new RegExp(`\\b(one)\\s+(?=plus|minus|times|multiplied|divided|equals|equal|percent|%|\\+|\\-|\\*|\\/|=)`, 'gi'), '1 ');
    out = out.replace(new RegExp(`(?<=plus|minus|times|multiplied by|divided by|equals|equal to|\\+|\\-|\\*|\\/|=)\\s+(one)\\b`, 'gi'), ' 1');
  }

  // Spoken math operators & symbols
  out = out.replace(/\b(?:is\s+)?equal\s+to\b|\bequals\b/gi, ' = ');
  out = out.replace(/\bplus\b/gi, ' + ');
  out = out.replace(/\bminus\b(?=\s*[\d(a-zA-Z])/gi, ' - ');
  out = out.replace(/\bnegative\s+(\d+(?:\.\d+)?)\b/gi, '-$1');
  out = out.replace(/\bmultiplied\s+by\b/gi, ' * ');
  out = out.replace(/\bdivided\s+by\b/gi, ' / ');
  out = out.replace(/\b(\d+(?:\.\d+)?)\s+percent\b/gi, '$1%');
  out = out.replace(/\b(\d+(?:\.\d+)?)\s+degrees?\b/gi, '$1°');
  out = out.replace(/\b([a-zA-Z0-9])\s+squared\b/gi, '$1²');
  out = out.replace(/\b([a-zA-Z0-9])\s+cubed\b/gi, '$1³');
  if (aggressiveMath) {
    out = out.replace(/\b(\d+(?:\.\d+)?)\s+times\s+(\d+(?:\.\d+)?)\b/gi, '$1 * $2');
    out = out.replace(/\bless\s+than\b/gi, ' < ');
    out = out.replace(/\bgreater\s+than\b/gi, ' > ');
  }

  // Spoken file extensions & domains: "app dot pdf", "dot exe", "google dot com"
  const STOP_BEFORE_DOT = /^(and|or|the|a|an|in|on|at|to|of|is|was|for|with|this|that|it|my|your|his|her)$/i;
  out = out.replace(/\b([a-zA-Z0-9_-]+)\s+dot\s+([a-zA-Z0-9]+)\b/gi, (match, name, ext) => {
    if (!STOP_BEFORE_DOT.test(name) && FILE_EXTS.has(ext.toLowerCase())) {
      return `${name.toLowerCase()}.${ext.toLowerCase()}`;
    }
    return match;
  });
  out = out.replace(/(?:^|\s)dot\s+([a-zA-Z0-9]+)\b/gi, (match, ext) => {
    if (FILE_EXTS.has(ext.toLowerCase())) {
      return (match.startsWith(' ') ? ' ' : '') + `.${ext.toLowerCase()}`;
    }
    return match;
  });

  // Spoken punctuation commands
  out = out.replace(/\b(?:new|next)\s+paragraph\b[.,]?/gi, '\n\n');
  out = out.replace(/\b(?:new|next)\s+line\b[.,]?/gi, '\n');
  out = out.replace(/\bopen\s+(?:bracket|parenthesis|paren)\b/gi, ' (');
  out = out.replace(/\bclose\s+(?:bracket|parenthesis|paren)\b/gi, ') ');
  out = out.replace(/\bopen\s+square\s+bracket\b/gi, ' [');
  out = out.replace(/\bclose\s+square\s+bracket\b/gi, '] ');
  out = out.replace(/\bquestion\s+mark\b/gi, '?');
  out = out.replace(/\bexclamation\s+(?:mark|point)\b/gi, '!');
  out = out.replace(/\bsemi\s*colon\b/gi, ';');
  out = out.replace(/\bcolon\b/gi, ':');
  out = out.replace(/\bfull\s+stop\b/gi, '.');
  out = out.replace(/\bcomma\b/gi, ',');

  // Clean up spacing around numbers & operators
  out = out.replace(/(\d)\s*,\s*(\d)/g, '$1, $2');
  out = out.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  out = out.replace(/\[\s+/g, '[').replace(/\s+\]/g, ']');

  return out;
}

function capitalizeSentences(text) {
  return text
    .replace(/(^|[.!?]\s+|\n+)([a-z])/g, (m, prefix, ch) => prefix + ch.toUpperCase());
}

function formatNumberedList(text) {
  // Handle explicit spoken list markers like "1. ...", "one dot ...", "point 1 ...", "number 1 ...", "next point ..."
  let out = text;

  // Convert "one dot" / "two dot" / "1 dot" / "2 dot" at start or after punctuation/space
  const markerMap = {
    one: '1', two: '2', three: '3', four: '4', five: '5',
    six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  };

  out = out.replace(
    /(?:^|[.!?\n]\s*|\s+)(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:dot|point)\s+/gi,
    (m, num) => {
      const n = markerMap[num.toLowerCase()] || num;
      return `\n${n}. `;
    }
  );
  out = out.replace(
    /(?:^|[.!?\n]\s*|\s+)(?:point|number|item)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b[.:]?\s*/gi,
    (m, num) => {
      const n = markerMap[num.toLowerCase()] || num;
      return `\n${n}. `;
    }
  );
  out = out.replace(/(?:^|[.!?\n]\s*|\s+)next\s+point\b[.:]?\s*/gi, '\n• ');

  // Fix consecutive "1. 2." or "1.2." if user said "one dot two dot"
  out = out.trim();

  // If explicit numbered lines were detected, re-number cleanly and capitalize each item
  const lines = out.split(/\n+/).map(l => l.trim()).filter(Boolean);
  const hasExplicit = lines.some(l => /^(\d+\.|•)\s*/.test(l));

  if (hasExplicit) {
    let idx = 1;
    return lines.map((line) => {
      const cleaned = line.replace(/^(\d+\.|•)\s*/, '').trim();
      const cap = cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : '';
      return `${idx++}. ${cap}`;
    }).join('\n');
  }

  // Otherwise split by sentence boundaries into a numbered list
  const sentences = out
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(Boolean);

  if (sentences.length <= 1) {
    const cap = out ? out.charAt(0).toUpperCase() + out.slice(1) : '';
    return cap ? `1. ${cap}` : '';
  }

  return sentences.map((s, i) => {
    const cap = s.charAt(0).toUpperCase() + s.slice(1);
    return `${i + 1}. ${cap}`;
  }).join('\n');
}

function formatHeadingAndKeywords(text) {
  let out = text.trim();

  // Explicit voice commands: "heading ...", "subheading ...", "keyword ..."
  out = out.replace(/(?:^|\n\s*|\.\s*)(?:sub\s*heading|subheading)\s+([^\n.!?]+)[.!?]?/gi, (_, h) => `\n## ${h.trim()}\n`);
  out = out.replace(/(?:^|\n\s*|\.\s*)(?:heading|title)\s+([^\n.!?]+)[.!?]?/gi, (_, h) => `\n# ${h.trim()}\n`);
  out = out.replace(/(?:^|\n\s*|\.\s*)(?:keywords?|key\s*points?)\s*[:\-]?\s*/gi, '\n- **Keywords:** ');

  const lines = out.split(/\n+/).map(l => l.trim()).filter(Boolean);
  if (lines.some(l => l.startsWith('#') || l.startsWith('- '))) {
    return lines.map(l => {
      if (l.startsWith('#')) {
        return l.replace(/^(#+\s*)(.)/, (_, p, c) => p + c.toUpperCase());
      }
      return l;
    }).join('\n');
  }

  // Auto-structure: first sentence/clause becomes Heading, remaining become keyword/bullet points
  const sentences = out.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  if (sentences.length === 0) return '';
  if (sentences.length === 1) {
    const clean = sentences[0].replace(/[.!?]+$/, '');
    return `# ${clean.charAt(0).toUpperCase() + clean.slice(1)}`;
  }

  const heading = sentences[0].replace(/[.!?]+$/, '');
  const bullets = sentences.slice(1).map((s) => {
    const cap = s.charAt(0).toUpperCase() + s.slice(1);
    return `- ${cap}`;
  });
  return `# ${heading.charAt(0).toUpperCase() + heading.slice(1)}\n${bullets.join('\n')}`;
}

/**
 * Process raw recognized text according to settings.
 */
function processTranscript(rawText, options = {}) {
  if (!rawText) return '';
  const {
    smartFormat = true,
    dictationMode = 'auto', // 'auto' | 'sentence' | 'numbered' | 'heading' | 'math'
    customDictionary = [],
  } = options;

  let text = String(rawText).trim();
  if (!text) return '';

  // 1. Built-in typo & spaced-acronym cleanup
  for (const [re, rep] of BUILTIN_TYPOS) {
    text = text.replace(re, rep);
  }

  // 2. User's custom & learned dictionary
  text = applyCustomDictionary(text, customDictionary);

  if (!smartFormat && dictationMode === 'auto') {
    return text.trim();
  }

  // 3. Numbers, dots, math operators, file extensions, spoken punctuation
  // In 'numbered' mode, preserve "one dot ..." / "two dot ..." for list formatting
  if (dictationMode === 'numbered') {
    // Only convert decimals like "one point five", not "one dot ..."
    text = text.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+point\s+(\d+|zero|one|two|three|four|five|six|seven|eight|nine)\b/gi,
      (m, l, r) => {
        const lv = /^\d+$/.test(l) ? l : (ONES[l.toLowerCase()] ?? l);
        const rv = /^\d+$/.test(r) ? r : (ONES[r.toLowerCase()] ?? r);
        return `${lv}.${rv}`;
      }
    );
    text = formatNumberedList(text);
    text = normalizeMathAndDots(text, false);
  } else if (dictationMode === 'math') {
    text = normalizeMathAndDots(text, true);
  } else {
    text = normalizeMathAndDots(text, false);
  }

  // 4. Mode-specific structuring
  if (dictationMode === 'heading') {
    text = formatHeadingAndKeywords(text);
  } else if (dictationMode === 'sentence') {
    text = capitalizeSentences(text);
    if (text && !/[.!?]$/.test(text)) text += '.';
  } else if (dictationMode === 'auto') {
    // Support inline voice commands even in auto mode
    if (/\b(?:heading|subheading|sub heading)\s+/i.test(text)) {
      text = formatHeadingAndKeywords(text);
    } else {
      text = capitalizeSentences(text);
    }
  }

  // 5. Final whitespace & punctuation polish (preserving newlines!)
  text = text
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]+/g, ' ')
        .replace(/\s+([,;!?，。！？；：]|\.(?![a-zA-Z0-9]))/g, '$1')
        .replace(/^[\s,.;:!?，。！？；：]+|[\s]+$/g, '')
        .trim()
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text;
}

/**
 * Self-learning helper: when a user edits a transcript in history,
 * extract a concise word/phrase correction rule if 1-3 words differ.
 */
function learnCorrectionFromEdit(oldText, newText) {
  const a = String(oldText || '').trim().split(/\s+/);
  const b = String(newText || '').trim().split(/\s+/);
  if (!a.length || !b.length) return null;

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const fromSlice = a.slice(start, endA + 1).join(' ').replace(/^[,.!?]+|[,.!?]+$/g, '');
  const toSlice = b.slice(start, endB + 1).join(' ').replace(/^[,.!?]+|[,.!?]+$/g, '');

  if (!fromSlice || !toSlice || fromSlice === toSlice) return null;
  if (fromSlice.split(/\s+/).length > 4 || toSlice.split(/\s+/).length > 4) return null;
  if (fromSlice.length < 2) return null;

  return { from: fromSlice, to: toSlice, learned: true, enabled: true };
}

module.exports = {
  processTranscript,
  learnCorrectionFromEdit,
};
