'use strict';
// A backstop: spots messages that probably carry a decision. Claude judges whether it is a lasting one.
// "never" and "always" give an instruction only when someone is told: "the menu never closes" does not.
const TOLD = String.raw`(?:^|[.!?:;,]\s*(?:(?:and|but|so)\s+)?|\b(?:we|you|claude|please|should|must|let'?s|ok|okay)\s+)(?:always|never)`;
const DECISION = new RegExp(String.raw`${TOLD}\b|\b(from now on|going forward|don'?t|do not|stop (using|doing|adding)|no more|we (use|prefer|agreed|decided|do not|don'?t)|let'?s (use|keep|stick)|use \S+ (instead|not)\b|instead of|not .{0,30} anymore|leave .{1,60} alone|hands off|(until|unless) .{3,}|for now|today only|this session|make sure|prefer|must(n'?t)?\b|should(n'?t)? (be|use|go))`, 'i');
// Wording that clearly outlives the current task. Only this holds the session open at the end.
const LASTING = new RegExp(String.raw`${TOLD}\b|\b(from now on|going forward|we (use|prefer|agreed|decided|never|always|don'?t)|leave .{1,60} alone|hands off|until .{3,}(merged|done|lands|ships|released|fixed)|today only|no more \w+ing|not .{0,30} anymore)\b`, 'i');
const CORRECTION = /\b(i (already )?(told|said|asked) (you|that)|as i said|like i said|(you did|did) it again|not again|again\?|how many times|we talked about|i've said)\b/i;

// A question asks about a decision, it does not make one.
const isQuestion = (text) => /^\s*(why|what|who|when|how|where|is|are|do|does|did)\b[^.!]*\?\s*$/i.test(text);

module.exports = {
  isDecision: (text) => !isQuestion(text) && (DECISION.test(text) || CORRECTION.test(text)),
  isLasting: (text) => !isQuestion(text) && (LASTING.test(text) || CORRECTION.test(text)),
  isCorrection: (text) => CORRECTION.test(text),
};
