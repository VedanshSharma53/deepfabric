/**
 * Words that say which way a receipt moves. Used by the rules reader to pick delay vs expedite,
 * and by validation to catch any reader (model or rules) that proposes the opposite direction
 * of what the note says ("R-102 slipped to tomorrow" must never become an expedite).
 */
export const LATER_WORDS =
  /\b(slip\w*|delay\w*|late|later|push(ed)? (back|out)|postpon\w*|resched\w*|moved? (out|back))\b/i;
export const EARLIER_WORDS =
  /\b(expedit\w*|earlier|sooner|rush\w*|air[- ]?freight\w*|by air|pull(ed)? in|bring (it )?forward)\b/i;
