import { formatDistanceToNow } from 'date-fns';
import { useState } from 'react';
import { StyleSheet, Text as RNText, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import type { TagColor } from '../../contracts/domain';
import { MAX_COMMENTS_PER_POST, REACTIONS } from '../../social/api';
import type { FeedComment, FeedPost, ReactionEmoji } from '../../social/api';
import { useNavStore } from '../../store/navStore';
import { useSocialStore } from '../../store/socialStore';
import { formatDuration } from '../lib/format';
import { errorText } from '../lib/social';
import { colors, fonts, radius, space, tag, themed } from '../theme';
import { BreakdownBar } from './BreakdownBar';
import { Button } from './Button';
import { MacPressable } from './mac';
import { Tag } from './Tag';
import { Text } from './Text';
import { TextField } from './TextField';

const AVATAR_COLORS: TagColor[] = ['blue', 'green', 'orange', 'purple', 'pink', 'yellow', 'brown', 'red'];

export function avatarColor(username: string): TagColor {
  let h = 0;
  for (let i = 0; i < username.length; i++) h = (h * 31 + username.charCodeAt(i)) % 1_000_003;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function Avatar({ username, size = 28 }: { username: string; size?: number }) {
  const tone = tag[avatarColor(username)];
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: tone.bg }]}>
      <RNText style={[styles.avatarText, { color: tone.text, fontSize: size * 0.45 }]}>{username.charAt(0).toUpperCase()}</RNText>
    </View>
  );
}

export function openProfile(userId: string, postId?: string) {
  useNavStore.getState().go('profile', postId ? { userId, postId } : { userId });
}

export interface PostCardProps {
  post: FeedPost;
  mine?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  /** Profile pages already show whose session it is. */
  hideAuthor?: boolean;
  /** Feed cards open the session; the detail view does not. */
  openOnPress?: boolean;
  /** Profile pages keep their own copy of the posts, so they reload after a reaction or comment. */
  onChanged?: () => void;
}

/** One friend's session in the feed: who, when, time, focus, breakdown, caption, reactions, comments. */
export function PostCard({ post, mine, testID, style, hideAuthor, openOnPress = true, onChanged }: PostCardProps) {
  const subjects = post.breakdown.filter((e) => e.label !== 'Distracted');
  const comments = post.comments ?? [];
  const reactions = post.reactions ?? [];
  const open = () => openProfile(post.userId, post.id);

  return (
    <View testID={testID} style={[styles.card, style]}>
      <View style={styles.head}>
        {hideAuthor ? null : (
          <MacPressable
            testID={testID ? `${testID}-author` : undefined}
            onPress={() => openProfile(post.userId)}
            accessibilityRole="button"
            accessibilityLabel={mine ? 'Your profile' : `@${post.username}`}>
            <View style={styles.author}>
              <Avatar username={post.username} />
              <Text weight="semibold" style={styles.name} numberOfLines={1}>
                {mine ? 'You' : `@${post.username}`}
              </Text>
            </View>
          </MacPressable>
        )}
        <Text variant="small" style={styles.flex} numberOfLines={1}>
          {formatDistanceToNow(post.createdAt, { addSuffix: true })}
        </Text>
        {post.streak > 0 ? <Tag icon="flame" label={`${post.streak} day${post.streak === 1 ? '' : 's'}`} color="orange" /> : null}
      </View>

      {openOnPress ? (
        <MacPressable testID={testID ? `${testID}-open` : undefined} onPress={open} accessibilityRole="button">
          <PostBody post={post} subjects={subjects} />
        </MacPressable>
      ) : (
        <PostBody post={post} subjects={subjects} />
      )}

      <ReactionBar postId={post.id} reactions={reactions} mine={post.myReaction ?? null} testID={testID} onChanged={onChanged} />
      <CommentThread
        postId={post.id}
        postAuthorId={post.userId}
        comments={comments}
        commentCount={post.commentCount ?? comments.length}
        testID={testID}
        onChanged={onChanged}
      />
    </View>
  );
}

function PostBody({ post, subjects }: { post: FeedPost; subjects: FeedPost['breakdown'] }) {
  return (
    <View>
      {post.caption ? <Text style={styles.caption}>{post.caption}</Text> : null}

      <View style={styles.stats}>
        <Stat value={formatDuration(post.totalS)} label="Focus time" />
        <Stat value={`${post.focusPct}%`} label="Focused" />
        {post.pomodoros > 0 ? <Stat value={String(post.pomodoros)} label={post.pomodoros === 1 ? 'Pomodoro' : 'Pomodoros'} /> : null}
        {subjects[0] ? <Stat value={subjects[0].label} label="Top subject" /> : null}
      </View>

      {post.breakdown.length ? <BreakdownBar entries={post.breakdown} legend legendTime height={8} animate={false} /> : null}
    </View>
  );
}

function ReactionBar({
  postId,
  reactions,
  mine,
  testID,
  onChanged,
}: {
  postId: string;
  reactions: NonNullable<FeedPost['reactions']>;
  mine: ReactionEmoji | null;
  testID?: string;
  onChanged?: () => void;
}) {
  const react = useSocialStore((s) => s.react);
  const [busy, setBusy] = useState(false);
  const countOf = (emoji: ReactionEmoji) => reactions.find((r) => r.emoji === emoji)?.count ?? 0;

  const press = (emoji: ReactionEmoji) => {
    if (busy || !react) return;
    setBusy(true);
    react(postId, emoji, mine)
      .then(() => onChanged?.())
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <View style={styles.reactions}>
      {REACTIONS.map((emoji) => {
        const count = countOf(emoji);
        const selected = mine === emoji;
        return (
          <MacPressable
            key={emoji}
            testID={testID ? `${testID}-react-${emoji}` : undefined}
            onPress={() => press(emoji)}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={`${emoji}${count ? ` ${count}` : ''}`}
            style={[styles.reaction, selected ? styles.reactionOn : null]}>
            <Text>
              {emoji}
              {count ? ` ${count}` : ''}
            </Text>
          </MacPressable>
        );
      })}
    </View>
  );
}

function CommentThread({
  postId,
  postAuthorId,
  comments,
  commentCount,
  testID,
  onChanged,
}: {
  postId: string;
  postAuthorId: string;
  comments: FeedComment[];
  commentCount: number;
  testID?: string;
  onChanged?: () => void;
}) {
  const userId = useSocialStore((s) => s.userId);
  const comment = useSocialStore((s) => s.comment);
  const removeComment = useSocialStore((s) => s.removeComment);
  const reportComment = useSocialStore((s) => s.reportComment);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const visible = comments.filter((c) => !c.hidden || c.userId === userId);
  const shown = open ? visible : visible.slice(-1);
  const extra = visible.length - shown.length;
  const atCap = commentCount >= MAX_COMMENTS_PER_POST;

  const send = () => {
    if (busy || !comment || !draft.trim()) return;
    setBusy(true);
    setError(null);
    comment(postId, draft)
      .then(() => {
        setDraft('');
        onChanged?.();
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  return (
    <View style={styles.comments}>
      {shown.map((c) => (
        <CommentRow
          key={c.id}
          comment={c}
          mine={c.userId === userId}
          canDelete={c.userId === userId || postAuthorId === userId}
          testID={testID ? `${testID}-comment-${c.id}` : undefined}
          onDelete={removeComment}
          onReport={reportComment}
          onChanged={onChanged}
        />
      ))}
      {extra > 0 ? (
        <MacPressable testID={testID ? `${testID}-comments-more` : undefined} onPress={() => setOpen(true)}>
          <Text variant="small">{`View ${visible.length} comments`}</Text>
        </MacPressable>
      ) : open && visible.length > 1 ? (
        <MacPressable testID={testID ? `${testID}-comments-less` : undefined} onPress={() => setOpen(false)}>
          <Text variant="small">Show fewer comments</Text>
        </MacPressable>
      ) : null}
      {open && commentCount > visible.length ? (
        <Text variant="small" muted>
          Showing the 10 most recent comments
        </Text>
      ) : null}
      {atCap ? (
        <Text testID={testID ? `${testID}-comment-cap` : undefined} variant="small" muted style={styles.compose}>
          This post already has 20 comments.
        </Text>
      ) : (
        <View style={styles.compose}>
          <TextField
            testID={testID ? `${testID}-comment` : undefined}
            value={draft}
            onChangeText={setDraft}
            placeholder="Write a comment"
            onSubmitEditing={send}
            style={styles.composeInput}
          />
          <Button
            testID={testID ? `${testID}-comment-send` : undefined}
            title={busy ? 'Posting…' : 'Comment'}
            variant="secondary"
            disabled={busy || !draft.trim()}
            onPress={send}
            style={styles.gapLeft}
          />
        </View>
      )}
      {error ? (
        <Text testID={testID ? `${testID}-comment-error` : undefined} variant="small" color={tag.red.text} style={styles.commentError}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function CommentRow({
  comment,
  mine,
  canDelete,
  testID,
  onDelete,
  onReport,
  onChanged,
}: {
  comment: FeedComment;
  mine: boolean;
  canDelete: boolean;
  testID?: string;
  onDelete?: (id: string) => Promise<void>;
  onReport?: (id: string) => Promise<void>;
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const act = (fn?: (id: string) => Promise<void>) => {
    if (busy || !fn) return;
    setBusy(true);
    fn(comment.id)
      .then(() => onChanged?.())
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <View testID={testID} style={styles.commentRow}>
      <View style={styles.flex}>
        <Text variant="small">
          <Text weight="medium">{mine ? 'You' : `@${comment.username}`}</Text>
          {comment.hidden ? ' · Hidden after reports' : ''}
          {`  ${comment.body}`}
        </Text>
      </View>
      {canDelete ? (
        <Button title="Delete" variant="ghost" disabled={busy} onPress={() => act(onDelete)} />
      ) : null}
      {mine ? null : (
        <Button
          testID={testID ? `${testID}-report` : undefined}
          title="Report"
          variant="ghost"
          disabled={busy}
          onPress={() => act(onReport)}
        />
      )}
    </View>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <View style={styles.stat}>
      <Text serif style={styles.statValue} numberOfLines={1}>
        {value}
      </Text>
      <Text variant="small">{label}</Text>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius * 2,
    padding: space.lg,
    backgroundColor: colors.raised,
  },
  head: { flexDirection: 'row', alignItems: 'center' },
  author: { flexDirection: 'row', alignItems: 'center' },
  avatar: { alignItems: 'center', justifyContent: 'center', marginRight: space.sm },
  avatarText: { fontFamily: fonts.semibold },
  name: { marginRight: space.sm, maxWidth: 220 },
  flex: { flex: 1 },
  caption: { marginTop: space.md },
  stats: { flexDirection: 'row', flexWrap: 'wrap', marginTop: space.md, marginBottom: space.sm },
  stat: { marginRight: space.xxl, marginBottom: space.xs },
  statValue: { fontFamily: fonts.serif, fontSize: 30, lineHeight: 36, color: colors.text },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', marginTop: space.md, gap: space.xs },
  reaction: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius,
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    backgroundColor: colors.bg,
  },
  reactionOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  comments: { marginTop: space.md },
  commentRow: { flexDirection: 'row', alignItems: 'center', marginTop: space.xs },
  compose: { flexDirection: 'row', alignItems: 'center', marginTop: space.sm },
  composeInput: { flex: 1 },
  commentError: { marginTop: space.xs },
  gapLeft: { marginLeft: space.sm },
}));
