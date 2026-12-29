/** A friend's profile: username, streak, shared focus time, and their posted sessions (#20). */
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { FeedPost, FriendProfile } from '../../social/api';
import { useNavStore } from '../../store/navStore';
import { useSocialStore } from '../../store/socialStore';
import { Button, Callout, Text } from '../components';
import { Avatar, PostCard } from '../components/PostCard';
import { Page } from '../layout/Page';
import { formatDuration } from '../lib/format';
import { errorText } from '../lib/social';
import { space, themed } from '../theme';
import { AuthGate } from './LoginPage';

export const PROFILE_PAGE = 10;

export function FriendProfilePage() {
  const status = useSocialStore((s) => s.status);
  const myId = useSocialStore((s) => s.userId);
  const userId = useNavStore((s) => s.params.userId);
  const postId = useNavStore((s) => s.params.postId);
  const loadFriend = useSocialStore((s) => s.loadFriend);
  const loadPost = useSocialStore((s) => s.loadPost);
  const go = useNavStore((s) => s.go);
  const [data, setData] = useState<FriendProfile | null>(null);
  const [session, setSession] = useState<FeedPost | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PROFILE_PAGE);
  const [tick, setTick] = useState(0);
  const reload = () => setTick((n) => n + 1);

  useEffect(() => {
    if (status !== 'signedIn' || !userId || !loadFriend) return;
    let alive = true;
    setError(null);
    loadFriend(userId)
      .then((next) => {
        if (alive) setData(next);
      })
      .catch((e: unknown) => {
        if (alive) setError(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, [status, userId, loadFriend, tick]);

  useEffect(() => {
    if (status !== 'signedIn' || !postId || !loadPost) {
      setSession(null);
      return;
    }
    let alive = true;
    loadPost(postId)
      .then((post) => {
        if (alive) setSession(post);
      })
      .catch((e: unknown) => {
        if (alive) setError(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, [status, postId, loadPost, tick]);

  if (status === 'loading') {
    return (
      <Page testID="page-friend" header={{ icon: 'users', title: 'Friend' }}>
        <Text muted>Loading…</Text>
      </Page>
    );
  }
  if (status !== 'signedIn') return <AuthGate />;

  const mine = userId === myId;
  const title = data ? (mine ? 'You' : `@${data.profile.username}`) : 'Friend';
  const back = () => {
    if (postId && userId) go('profile', { userId });
    else go('feed');
  };

  if (postId) {
    return (
      <Page
        testID="page-friend-session"
        header={{
          icon: 'users',
          title: session ? (mine ? 'Your session' : `@${session.username}'s session`) : 'Session',
          right: <Button testID="friend-back" title="Back" variant="secondary" onPress={back} />,
        }}>
        {error ? (
          <Callout testID="friend-error" icon="alert" tone="red">
            <Text>{error}</Text>
          </Callout>
        ) : !session ? (
          <Text muted>Loading…</Text>
        ) : (
          <PostCard
            testID={`post-${session.id}`}
            post={session}
            mine={session.userId === myId}
            hideAuthor
            openOnPress={false}
            onChanged={reload}
          />
        )}
      </Page>
    );
  }

  const posts = data?.posts ?? [];
  const rest = posts.length - shown;

  return (
    <Page
      testID="page-friend"
      header={{
        icon: 'users',
        title,
        subtitle: data ? (
          <Text variant="small">{`${data.posts.length} shared session${data.posts.length === 1 ? '' : 's'}`}</Text>
        ) : null,
        right: <Button testID="friend-back" title="Back" variant="secondary" onPress={back} />,
      }}>
      {error ? (
        <Callout testID="friend-error" icon="alert" tone="red">
          <Text>{error}</Text>
        </Callout>
      ) : !data ? (
        <Text muted>Loading…</Text>
      ) : (
        <>
          <View testID="friend-profile" style={styles.hero}>
            <Avatar username={data.profile.username} size={48} />
            <View style={styles.heroText}>
              <Text variant="h3">{mine ? 'You' : `@${data.profile.username}`}</Text>
              <Text muted>
                {data.streak > 0 ? `${data.streak} day streak · ` : ''}
                {`${formatDuration(data.totalS)} shared`}
              </Text>
            </View>
          </View>

          {posts.length === 0 ? (
            <Callout testID="friend-empty" icon="sprout" style={styles.block}>
              <Text>{mine ? 'You have not posted a session yet.' : 'No shared sessions yet.'}</Text>
            </Callout>
          ) : (
            <>
              {(rest > 0 ? posts.slice(0, shown) : posts).map((p) => (
                <PostCard
                  key={p.id}
                  testID={`post-${p.id}`}
                  post={p}
                  mine={p.userId === myId}
                  hideAuthor
                  style={styles.card}
                  onChanged={reload}
                />
              ))}
              {rest > 0 ? (
                <Button
                  testID="friend-more"
                  title={`Show ${Math.min(rest, PROFILE_PAGE)} more`}
                  variant="secondary"
                  onPress={() => setShown((n) => n + PROFILE_PAGE)}
                  style={styles.more}
                />
              ) : null}
            </>
          )}
        </>
      )}
    </Page>
  );
}

const styles = themed(() => StyleSheet.create({
  hero: { flexDirection: 'row', alignItems: 'center' },
  heroText: { marginLeft: space.md, flex: 1 },
  block: { marginTop: space.lg },
  card: { marginTop: space.lg },
  more: { alignSelf: 'flex-start', marginTop: space.lg },
}));
