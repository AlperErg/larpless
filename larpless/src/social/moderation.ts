/**
 * Comment checks shared by the app and, in SQL form, supabase/schema.sql's valid_comment().
 * Auto-moderation stays on the Friends server: no third-party filter sees the text.
 */

export const REACTIONS = ['👍', '🔥', '🎉', '❤️', '👏'] as const;
export type ReactionEmoji = (typeof REACTIONS)[number];

/** Same cap as a post caption. */
export const MAX_COMMENT = 280;
/** Newest comments the feed downloads for each post. */
export const COMMENTS_LOADED = 10;
/** Hard stop: a post cannot collect more comments than this. */
export const MAX_COMMENTS_PER_POST = 20;

/** Distinct reports that hide a comment from everyone except its author. */
export const REPORT_HIDE_AT = 3;

const URL_RE = /https?:\/\/|www\./i;
/** Harassment the server also refuses. Kept short on purpose: reports cover the rest. */
const BLOCKED_RE = [/\bkill yourself\b/i, /\bkys\b/i, /\bgo die\b/i];

export function isReaction(value: string): value is ReactionEmoji {
  return (REACTIONS as readonly string[]).includes(value);
}

/** Null when the comment can be posted; otherwise what is wrong, worded for people. */
export function commentProblem(raw: string): string | null {
  const body = raw.trim();
  if (!body) return 'Write a comment first.';
  if ([...body].length > MAX_COMMENT) return `Comments can be at most ${MAX_COMMENT} characters.`;
  if (URL_RE.test(body)) return 'Comments cannot include links.';
  if (BLOCKED_RE.some((re) => re.test(body))) return 'That comment is not allowed.';
  return null;
}
