import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, ImageBackground, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ScrollViewInstance } from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useAuth } from '@clerk/expo';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { getGetCurrentUserQueryKey, useGetCurrentUser } from '@workspace/api-client-react';
import { BrandHeader, EmptyState, Screen, cardImage, formatRiyadhDate, formatRiyadhTime } from '@/components/KickoffUI';
import { apiBaseUrl } from '@/lib/apiBaseUrl';
import { fetchWithTimeout } from '@/lib/fetchWithTimeout';
import { CheckInQrModal } from '@/components/CheckInQrModal';
import { LiveScoreboard } from '@/components/LiveScoreboard';
import { useColors } from '@/hooks/useColors';
import { loadSampleParticipants, matchRegistrationMock, saveSampleParticipants, sampleMatchListing } from '@/data/matchRegistrationMock';
import { isLocalPreviewMode } from '@/lib/localPreview';

type Registration = { id: string; userId: string; bookedByUserId: string; firstName: string; pitchSlot: number | null; paymentStatus: string; status: 'joined' | 'offered' | 'waitlisted' | 'checked_in'; offerExpiresAt?: string | null; myRating: { pitchRating: number; refereeRating: number | null } | null; match: { id: string; venueName: string; neighborhood: string; address: string; imageUrl: string; imageUrls: string[]; startsAt: string; durationMinutes: number; bookedCount: number; capacity: number; priceHalalas: number; isDemo: boolean; refereeUserId: string | null; liveStatus: string } };
type RecentMatch = { match: { id: string; venueName: string; neighborhood: string; imageUrl: string; imageUrls: string[]; startsAt: string; durationMinutes: number }; live: { score: { red: number; blue: number }; events: { type: 'goal' | 'yellow_card' | 'red_card'; team: 'red' | 'blue'; minute: number; scorerName: string; assistName: string | null }[]; players: { userId: string; firstName: string }[] }; endedAt: string; expiresAt: string };
type HistoryMatch = { match: RecentMatch['match']; score: { red: number; blue: number; goals: number }; endedAt: string };
type Notification = { id: string; kind: string; message: string; createdAt: string };

function BookingPhotos({ photos, venue }: { photos: (string | number)[]; venue: string }) {
  const colors = useColors();
  const storedPhotos = photos.filter(photo => typeof photo === 'number' || /^https:\/\//i.test(photo) || /^data:image\//i.test(photo)).slice(0, 3);
  const gallery: (string | number)[] = storedPhotos.length ? storedPhotos : [cardImage];
  const [width, setWidth] = useState(320);
  const [active, setActive] = useState(0);
  const [failedPhotos, setFailedPhotos] = useState<Record<number, boolean>>({});
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const galleryKey = gallery.join('|');
  useEffect(() => { setActive(0); setFailedPhotos({}); scrollRef.current?.scrollTo({ x: 0, animated: false }); }, [galleryKey]);
  useEffect(() => {
    if (gallery.length < 2) return;
    const timer = setInterval(() => setActive(current => {
      const next = (current + 1) % gallery.length;
      scrollRef.current?.scrollTo({ x: next * width, animated: true });
      return next;
    }), 5000);
    return () => clearInterval(timer);
  }, [galleryKey, width]);
  return <View style={photoStyles.wrap} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <ScrollView ref={scrollRef} horizontal pagingEnabled nestedScrollEnabled showsHorizontalScrollIndicator={false} onMomentumScrollEnd={event => setActive(Math.min(gallery.length - 1, Math.round(event.nativeEvent.contentOffset.x / width)))}>
      {gallery.map((photo, index) => <ImageBackground key={`${index}-${String(photo).slice(0, 32)}`} source={failedPhotos[index] || typeof photo === 'number' && photo === cardImage ? cardImage : typeof photo === 'number' ? photo : { uri: photo }} onError={() => setFailedPhotos(current => ({ ...current, [index]: true }))} resizeMode="cover" accessibilityLabel={`${venue} pitch photo ${index + 1} of ${gallery.length}`} style={[photoStyles.image, { width }]}><View style={photoStyles.shade} /><Text style={photoStyles.photoCount}>{index + 1} / {gallery.length}</Text></ImageBackground>)}
    </ScrollView>
    {gallery.length > 1 ? <View style={photoStyles.dots}>{gallery.map((_, index) => <Pressable key={index} accessibilityRole="button" accessibilityLabel={`Show pitch photo ${index + 1} of ${gallery.length}`} onPress={() => { setActive(index); scrollRef.current?.scrollTo({ x: index * width, animated: true }); }} style={photoStyles.dotHit}><View style={[photoStyles.dot, { backgroundColor: active === index ? colors.primary : 'rgba(255,255,255,.75)' }]} /></Pressable>)}</View> : null}
  </View>;
}

export default function MyMatchesScreen() {
  const colors = useColors(); const router = useRouter(); const { getToken, userId } = useAuth();
  const user = useGetCurrentUser({ query: { queryKey: getGetCurrentUserQueryKey(), enabled: true, retry: false } });
  const [items, setItems] = useState<Registration[]>([]); const [recentMatches, setRecentMatches] = useState<RecentMatch[]>([]); const [historyMatches, setHistoryMatches] = useState<HistoryMatch[]>([]); const [historyNextOffset, setHistoryNextOffset] = useState<number | null>(null); const [historyLoading, setHistoryLoading] = useState(false); const [notifications, setNotifications] = useState<Notification[]>([]); const [error, setError] = useState(''); const [busy, setBusy] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(Date.now());
  const [matchView, setMatchView] = useState<'live' | 'past'>('live');
  const [sampleBooking, setSampleBooking] = useState<{ userId: string; firstName: string; pitchSlot: number } | null>(null);
  const [pitchRatings, setPitchRatings] = useState<Record<string, number>>({}); const [refereeRatings, setRefereeRatings] = useState<Record<string, number>>({}); const [ratingsSaved, setRatingsSaved] = useState<Record<string, boolean>>({});
  const [qr, setQr] = useState<{ value: string; venue: string; player: string; pitchSlot: number | null; expiresAt: string; testOnly?: boolean } | null>(null); const [pushEnabled, setPushEnabled] = useState(false);
  const apiBase = apiBaseUrl;
  const openMatchDetails = (matchId: string) => router.push({ pathname: '/match-registration', params: { id: matchId } });
  useEffect(() => {
    let active = true;
    const currentUserId = user.data?.id ?? userId;
    if (!isLocalPreviewMode || !currentUserId) { setSampleBooking(null); return () => { active = false; }; }
    void loadSampleParticipants().then(rows => {
      if (!active) return;
      const mine = rows.find(row => row.userId === currentUserId);
      setSampleBooking(mine?.pitchSlot == null ? null : { userId: mine.userId, firstName: mine.firstName, pitchSlot: mine.pitchSlot });
    });
    return () => { active = false; };
  }, [user.data?.id, userId]);
  const request = useCallback(async (path: string, init: RequestInit = {}) => { const token = await getToken(); const response = await fetchWithTimeout(`${apiBase}/api${path}`, { ...init, headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers } }); const payload = response.status === 204 ? null : await response.json(); if (!response.ok) throw new Error(payload?.error || 'Could not complete your request.'); return payload; }, [apiBase, getToken]);
  const load = useCallback(async () => { if (isLocalPreviewMode) { setItems([]); setRecentMatches([]); setHistoryMatches([]); setHistoryNextOffset(null); setNotifications([]); setError(''); return; } try { const [registrations, alerts, recent, history] = await Promise.all([request('/me/registrations'), request('/me/notifications'), request('/me/recent-matches'), request('/me/match-history?offset=0')]); setItems(registrations); setRecentMatches(recent); setHistoryMatches(history.items); setHistoryNextOffset(history.nextOffset); setNotifications(alerts); setRatingsSaved(Object.fromEntries(registrations.filter((entry: Registration) => entry.myRating).map((entry: Registration) => [entry.match.id, true]))); setPitchRatings(Object.fromEntries(registrations.filter((entry: Registration) => entry.myRating).map((entry: Registration) => [entry.match.id, entry.myRating!.pitchRating]))); setRefereeRatings(Object.fromEntries(registrations.filter((entry: Registration) => entry.myRating?.refereeRating).map((entry: Registration) => [entry.match.id, entry.myRating!.refereeRating!]))); setError(''); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load your matches.'); } }, [request]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const timer = setInterval(() => setClockNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  const action = async (key: string, run: () => Promise<void>) => { setBusy(key); setError(''); try { await run(); await load(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Action failed.'); } finally { setBusy(null); } };
  const requestRefund = (entry: Registration) => Alert.alert(
    'Request a refund?',
    Date.now() <= new Date(entry.match.startsAt).getTime() - 24 * 60 * 60_000
      ? '24 hours or more before kickoff: full refund. Your place will be released when the refund is processed.'
      : 'Within 24 hours of kickoff: your place will be released. A 50% refund is due only if another player successfully books and pays for your place before kickoff. If no one replaces you, no refund is due under this policy.',
    [{ text: 'Keep my place', style: 'cancel' }, { text: 'Continue', style: 'destructive', onPress: () => void action(`refund-${entry.id}`, async () => { await request(`/matches/${entry.match.id}/registrations/me?registrationId=${encodeURIComponent(entry.id)}`, { method: 'DELETE' }); }) }],
  );
  const loadMoreHistory = async () => { if (historyNextOffset == null || historyLoading) return; setHistoryLoading(true); try { const page = await request(`/me/match-history?offset=${historyNextOffset}`); setHistoryMatches(current => [...current, ...page.items]); setHistoryNextOffset(page.nextOffset); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load older matches.'); } finally { setHistoryLoading(false); } };
  const enablePush = async () => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') { Alert.alert('Push alerts need the app', 'Open KORZA | كورزا on an iPhone or Android device to enable match alerts.'); return; }
    try {
      if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('match-updates', { name: 'Match updates', importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 250, 250, 250] });
      let permission = await Notifications.getPermissionsAsync();
      if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
      if (!permission.granted) { Alert.alert('Alerts are off', 'Allow notifications in your device settings to receive waitlist offers.'); return; }
      const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID || Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
      if (!projectId) throw new Error('Push notifications need an EAS project ID. Set EXPO_PUBLIC_EAS_PROJECT_ID and make a development build.');
      const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
      await request('/me/push-token', { method: 'POST', body: JSON.stringify({ token, platform: Platform.OS }) });
      setPushEnabled(true); Alert.alert('Match alerts enabled', 'We’ll send you a push notification when your waitlist place opens.');
    } catch (cause) { Alert.alert('Could not enable alerts', cause instanceof Error ? cause.message : 'Try again on a development build.'); }
  };
  const activeItems = items.filter(entry => entry.match.liveStatus !== 'full_time');
  const visibleRecentMatches = recentMatches.filter(entry => new Date(entry.expiresAt).getTime() > clockNow);
  const historyOnlyMatches = historyMatches.filter(entry => new Date(entry.endedAt).getTime() <= clockNow - 12 * 60 * 60_000);
  const demoMatchBooking = items.find(entry => entry.match.isDemo && entry.status === 'joined');
  const previewBooking = sampleBooking ?? {
    userId: user.data?.id ?? userId ?? matchRegistrationMock.currentUser.userId,
    firstName: matchRegistrationMock.currentUser.firstName,
    pitchSlot: 0,
  };
  return <><Screen refreshing={false} onRefresh={() => { void load(); }}><BrandHeader user={user.data} subtitle="RIYADH" />
    <Text style={[styles.pageTitle, { color: colors.foreground }]}>My matches</Text>
    {demoMatchBooking ? <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.venue, { color: colors.foreground }]}>Test match check-in</Text>
      <Text style={[styles.meta, { color: colors.mutedForeground }]}>{demoMatchBooking.match.venueName} · {formatRiyadhDate(demoMatchBooking.match.startsAt)} · {formatRiyadhTime(demoMatchBooking.match.startsAt)} Riyadh · Free booking</Text>
      {clockNow < new Date(demoMatchBooking.match.startsAt).getTime() + demoMatchBooking.match.durationMinutes * 60_000
        ? <Pressable accessibilityRole="button" disabled={busy === `check-in-${demoMatchBooking.id}`} onPress={() => void action(`check-in-${demoMatchBooking.id}`, async () => {
          const result = await request(`/matches/${demoMatchBooking.match.id}/check-in-token?registrationId=${encodeURIComponent(demoMatchBooking.id)}`);
          setQr({ venue: demoMatchBooking.match.venueName, player: demoMatchBooking.firstName, pitchSlot: demoMatchBooking.pitchSlot, expiresAt: result.expiresAt, value: `kickoff://check-in?matchId=${encodeURIComponent(demoMatchBooking.match.id)}&token=${encodeURIComponent(result.token)}` });
        })} style={[styles.button, { backgroundColor: colors.primary }]}><Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{busy === `check-in-${demoMatchBooking.id}` ? 'Preparing…' : 'Show check-in QR'}</Text></Pressable>
        : <Text style={[styles.meta, { color: colors.mutedForeground }]}>Check-in window closed</Text>}
    </View> : null}
    {isLocalPreviewMode ? <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.venue, { color: colors.foreground }]}>Test match check-in</Text>
      <Text style={[styles.meta, { color: colors.mutedForeground }]}>Keep this preview QR handy while testing. It is not valid for venue check-in.</Text>
      <Pressable accessibilityRole="button" onPress={() => setQr({
        venue: matchRegistrationMock.match.pitchName,
        player: previewBooking.firstName,
        pitchSlot: previewBooking.pitchSlot,
        expiresAt: new Date(new Date(matchRegistrationMock.match.startsAt).getTime() + matchRegistrationMock.match.durationHours * 60 * 60_000).toISOString(),
        value: `kickoff://sample-check-in?matchId=${encodeURIComponent(sampleMatchListing.id)}&userId=${encodeURIComponent(previewBooking.userId)}`,
        testOnly: true,
      })} style={[styles.button, { backgroundColor: colors.primary }]}><Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Show test match QR</Text></Pressable>
    </View> : null}
    <View style={[matchViewStyles.matchTabs, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable accessibilityRole="button" accessibilityState={{ selected: matchView === 'live' }} onPress={() => setMatchView('live')} style={[matchViewStyles.matchTab, matchView === 'live' && { backgroundColor: colors.primary }]}>
        <Feather name="activity" size={15} color={matchView === 'live' ? colors.primaryForeground : colors.mutedForeground} /><Text style={[matchViewStyles.matchTabText, { color: matchView === 'live' ? colors.primaryForeground : colors.mutedForeground }]}>Live & upcoming</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ selected: matchView === 'past' }} onPress={() => setMatchView('past')} style={[matchViewStyles.matchTab, matchView === 'past' && { backgroundColor: colors.primary }]}>
        <Feather name="clock" size={15} color={matchView === 'past' ? colors.primaryForeground : colors.mutedForeground} /><Text style={[matchViewStyles.matchTabText, { color: matchView === 'past' ? colors.primaryForeground : colors.mutedForeground }]}>Past matches</Text>
      </Pressable>
    </View>
    {matchView === 'live' ? <Pressable accessibilityRole="button" onPress={() => void enablePush()} style={[styles.alertButton, { borderColor: `${colors.yellow}44`, backgroundColor: `${colors.yellow}12` }]}><Feather name="bell" size={17} color={colors.yellow} /><Text style={[styles.alertButtonText, { color: colors.foreground }]}>{pushEnabled ? 'Match alerts enabled' : 'Enable match alerts'}</Text><Feather name="arrow-up-right" size={15} color={colors.yellow} /></Pressable> : null}
    {matchView === 'live' ? notifications.filter((note) => note.kind === 'waitlist_offer').map((note) => <View key={note.id} style={[styles.notice, { borderColor: colors.primary, backgroundColor: colors.card }]}><Feather name="bell" size={17} color={colors.primary} /><Text style={[styles.noticeText, { color: colors.foreground }]}>{note.message}</Text></View>) : null}
    {error ? <Text accessibilityRole="alert" style={[styles.error, { color: colors.destructive }]}>{error}</Text> : null}
    {matchView === 'live' ? <>
    <View style={styles.sectionHeadingRow}><Text style={[styles.sectionHeading, { color: colors.foreground }]}>Live and upcoming</Text></View>
    {activeItems.length ? activeItems.map((entry) => <View key={entry.id} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}><BookingPhotos photos={entry.match.imageUrls?.length ? entry.match.imageUrls : /^https:\/\//i.test(entry.match.imageUrl) ? [entry.match.imageUrl] : []} venue={entry.match.venueName} /><Text style={[styles.venue, { color: colors.foreground }]}>{entry.match.venueName}</Text><Text style={[styles.meta, { color: colors.mutedForeground }]}>{entry.match.neighborhood} · {formatRiyadhDate(entry.match.startsAt)} · {formatRiyadhTime(entry.match.startsAt)} Riyadh</Text><Text style={[styles.meta, { color: colors.mutedForeground }]}>{entry.firstName}{entry.pitchSlot === null ? '' : ` · Pitch spot ${entry.pitchSlot + 1}`} · {entry.bookedByUserId === user.data?.id && entry.userId !== user.data?.id ? 'Booked by you' : entry.userId !== user.data?.id ? 'Booked by another player' : 'Your ticket'}</Text><View style={[styles.status, { backgroundColor: colors.secondary }]}><Text style={[styles.statusText, { color: colors.primary }]}>{entry.status === 'offered' ? 'PLACE OFFERED' : entry.status.replace('_', ' ').toUpperCase()}</Text></View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open details for ${entry.match.venueName}`} onPress={() => openMatchDetails(entry.match.id)} style={[matchViewStyles.matchDetailsButton, { backgroundColor: `${colors.primary}14`, borderColor: `${colors.primary}55` }]}><Text style={[matchViewStyles.matchDetailsButtonText, { color: colors.primary }]}>Open match details</Text><Feather name="arrow-up-right" size={16} color={colors.primary} /></Pressable>
      {entry.userId === user.data?.id && Date.now() >= new Date(entry.match.startsAt).getTime() - 3 * 60 * 60_000 && Date.now() <= new Date(entry.match.startsAt).getTime() + (entry.match.durationMinutes + 180) * 60_000 ? <LiveScoreboard matchId={entry.match.id} compact /> : null}
      {entry.status === 'joined' ? <Text style={[styles.paymentStatus, { color: colors.mutedForeground }]}>{entry.paymentStatus === 'free' ? 'BOOKED · no payment collected during testing' : entry.paymentStatus === 'paid' ? 'PAID' : `Payment status: ${entry.paymentStatus.toUpperCase()}`}</Text> : null}
      {(entry.status === 'joined' || entry.status === 'checked_in') && Date.now() >= new Date(entry.match.startsAt).getTime() + entry.match.durationMinutes * 60_000 ? ratingsSaved[entry.match.id] ? <Text style={[styles.ratingThanks, { color: colors.primary }]}>Thanks for rating this match.</Text> : <View style={[styles.ratingBox, { borderColor: colors.border, backgroundColor: colors.background }]}><Text style={[styles.ratingTitle, { color: colors.foreground }]}>How was the match?</Text><Text style={[styles.ratingLabel, { color: colors.mutedForeground }]}>PITCH</Text><RatingStars value={pitchRatings[entry.match.id] || 0} onChange={value => setPitchRatings(current => ({ ...current, [entry.match.id]: value }))} />{entry.match.refereeUserId ? <><Text style={[styles.ratingLabel, { color: colors.mutedForeground }]}>REFEREE</Text><RatingStars value={refereeRatings[entry.match.id] || 0} onChange={value => setRefereeRatings(current => ({ ...current, [entry.match.id]: value }))} /></> : null}<Pressable accessibilityRole="button" disabled={!pitchRatings[entry.match.id] || busy === `rating-${entry.match.id}`} onPress={() => void action(`rating-${entry.match.id}`, async () => { await request(`/matches/${entry.match.id}/ratings`, { method: 'POST', body: JSON.stringify({ pitchRating: pitchRatings[entry.match.id], refereeRating: refereeRatings[entry.match.id] || null }) }); setRatingsSaved(current => ({ ...current, [entry.match.id]: true })); })} style={[styles.ratingSubmit, { backgroundColor: colors.primary, opacity: !pitchRatings[entry.match.id] || busy === `rating-${entry.match.id}` ? 0.5 : 1 }]}><Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{busy === `rating-${entry.match.id}` ? 'Saving rating…' : 'Send rating'}</Text></Pressable></View> : null}
      {entry.status === 'offered' ? <Pressable accessibilityRole="button" disabled={busy === entry.id} onPress={() => void action(entry.id, async () => { await request(`/matches/${entry.match.id}/waitlist/accept`, { method: 'POST' }); })} style={[styles.button, { backgroundColor: colors.primary }]}><Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{busy === entry.id ? 'Accepting…' : 'Accept place'}</Text></Pressable> : null}
      {entry.status === 'joined' ? <>
        {!entry.match.isDemo ? Date.now() < new Date(entry.match.startsAt).getTime() + entry.match.durationMinutes * 60_000
          ? <Pressable accessibilityRole="button" disabled={busy === entry.id} onPress={() => void action(entry.id, async () => { const result = await request(`/matches/${entry.match.id}/check-in-token?registrationId=${encodeURIComponent(entry.id)}`); setQr({ venue: entry.match.venueName, player: entry.firstName, pitchSlot: entry.pitchSlot, expiresAt: result.expiresAt, value: `kickoff://check-in?matchId=${encodeURIComponent(entry.match.id)}&token=${encodeURIComponent(result.token)}` }); })} style={[styles.button, { backgroundColor: colors.primary }]}><Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{busy === entry.id ? 'Preparing…' : 'Show check-in QR'}</Text></Pressable>
          : <Text style={[styles.meta, { color: colors.mutedForeground }]}>Check-in window closed</Text> : null}
        {entry.paymentStatus === 'paid' ? <Pressable accessibilityRole="button" disabled={busy === `refund-${entry.id}`} onPress={() => requestRefund(entry)} style={[styles.cancel, { borderColor: colors.destructive }]}><Text style={[styles.cancelText, { color: colors.destructive }]}>{busy === `refund-${entry.id}` ? 'Requesting…' : 'Request refund'}</Text></Pressable> : <Pressable accessibilityRole="button" disabled={busy === `cancel-${entry.id}`} onPress={() => void action(`cancel-${entry.id}`, async () => { await request(`/matches/${entry.match.id}/registrations/me?registrationId=${encodeURIComponent(entry.id)}`, { method: 'DELETE' }); })} style={[styles.cancel, { borderColor: colors.border }]}><Text style={[styles.cancelText, { color: colors.mutedForeground }]}>Cancel booking</Text></Pressable>}
      </> : null}
      {entry.status === 'waitlisted' ? <Pressable accessibilityRole="button" disabled={busy === `cancel-${entry.id}`} onPress={() => void action(`cancel-${entry.id}`, async () => { await request(`/matches/${entry.match.id}/registrations/me?registrationId=${encodeURIComponent(entry.id)}`, { method: 'DELETE' }); })} style={[styles.cancel, { borderColor: colors.border }]}><Text style={[styles.cancelText, { color: colors.mutedForeground }]}>Leave waitlist</Text></Pressable> : null}
    </View>) : null}
    {sampleBooking ? <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}><BookingPhotos photos={matchRegistrationMock.match.imageUrls || []} venue={matchRegistrationMock.match.pitchName} /><Text style={[styles.venue, { color: colors.foreground }]}>{matchRegistrationMock.match.pitchName}</Text><Text style={[styles.meta, { color: colors.mutedForeground }]}>{matchRegistrationMock.match.area} · {formatRiyadhDate(matchRegistrationMock.match.startsAt)} · {formatRiyadhTime(matchRegistrationMock.match.startsAt)} Riyadh</Text><Text style={[styles.meta, { color: colors.mutedForeground }]}>{sampleBooking.firstName} · Pitch spot {sampleBooking.pitchSlot + 1} · Your ticket</Text><View style={[styles.status, { backgroundColor: colors.secondary }]}><Text style={[styles.statusText, { color: colors.primary }]}>CONFIRMED</Text></View><Text style={[styles.paymentStatus, { color: colors.mutedForeground }]}>Payment skipped · no money collected</Text><Pressable accessibilityRole="button" accessibilityLabel="Open sample match details" onPress={() => openMatchDetails(sampleMatchListing.id)} style={[styles.historyButton, { borderColor: colors.border }]}><Text style={[styles.buttonText, { color: colors.foreground }]}>Open match details</Text><Feather name="arrow-up-right" size={15} color={colors.primary} /></Pressable><Pressable accessibilityRole="button" onPress={() => void loadSampleParticipants().then(rows => { setSampleBooking(null); return saveSampleParticipants(rows.filter(row => row.userId !== sampleBooking.userId)); })} style={[styles.cancel, { borderColor: colors.border }]}><Text style={[styles.cancelText, { color: colors.mutedForeground }]}>Cancel reservation</Text></Pressable></View> : null}
    {!activeItems.length && !sampleBooking && !error ? <EmptyState icon="calendar" title="No live or upcoming matches." body="Browse open games to join the next one." action="Discover matches" onAction={() => router.push('/(tabs)/matches')} /> : null}
    </> : <>
    <Text style={[styles.sectionHeading, { color: colors.foreground, marginTop: 20 }]}>Recently played</Text>
    <Text style={[styles.meta, { color: colors.mutedForeground, marginTop: -5, marginBottom: 11 }]}>Final scores stay here for 12 hours after full time.</Text>
    {visibleRecentMatches.length ? visibleRecentMatches.map(entry => <View key={entry.match.id} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}><BookingPhotos photos={entry.match.imageUrls?.length ? entry.match.imageUrls : /^https:\/\//i.test(entry.match.imageUrl) ? [entry.match.imageUrl] : []} venue={entry.match.venueName} />
      <View style={styles.recentHeading}><View style={{ flex: 1 }}><Text style={[styles.venue, { color: colors.foreground }]}>{entry.match.venueName}</Text><Text style={[styles.meta, { color: colors.mutedForeground }]}>{entry.match.neighborhood} · {formatRiyadhDate(entry.match.startsAt)} · {formatRiyadhTime(entry.match.startsAt)}</Text></View><View style={[styles.finishedPill, { backgroundColor: colors.secondary }]}><Text style={[styles.finishedText, { color: colors.primary }]}>FULL TIME</Text></View></View>
      <View style={styles.finalScore}><Text style={[styles.scoreTeam, { color: '#FF5364' }]}>RED</Text><Text style={[styles.scoreNumber, { color: colors.foreground }]}>{entry.live.score.red}</Text><Text style={[styles.scoreDash, { color: colors.mutedForeground }]}>–</Text><Text style={[styles.scoreNumber, { color: colors.foreground }]}>{entry.live.score.blue}</Text><Text style={[styles.scoreTeam, { color: '#579BFF' }]}>BLUE</Text></View>
      <Text style={[styles.meta, { color: colors.mutedForeground, textAlign: 'center' }]}>{entry.live.players.length} players · {entry.live.events.filter(event => event.type === 'goal').length} goals · {entry.live.events.filter(event => event.type === 'yellow_card' || event.type === 'red_card').length} cards</Text>
      {entry.live.events.slice(-3).reverse().map((event, index) => <View key={`${entry.match.id}-${event.minute}-${index}`} style={styles.recentEvent}><Feather name={event.type === 'goal' ? 'award' : 'alert-triangle'} size={13} color={event.type === 'yellow_card' ? '#F4C542' : event.type === 'red_card' ? '#EF4444' : event.team === 'red' ? '#FF5364' : '#579BFF'} /><Text numberOfLines={1} style={[styles.meta, { color: colors.mutedForeground, marginTop: 0, flex: 1 }]}>{event.type === 'goal' ? `⚽ ${event.scorerName}${event.assistName ? ` · assist ${event.assistName}` : ''}` : `${event.type === 'yellow_card' ? '🟨' : '🟥'} ${event.scorerName} · ${event.type === 'yellow_card' ? 'Yellow card' : 'Red card'}`} · {event.minute}′</Text></View>)}
      <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/match-registration', params: { id: entry.match.id, view: 'played' } })} style={[styles.button, { backgroundColor: colors.primary }]}><Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Open match details</Text></Pressable>
      <Text style={[styles.meta, { textAlign: 'center', fontSize: 9 }]}>Match data is removed after {formatRiyadhTime(entry.expiresAt)} Riyadh.</Text>
    </View>) : <Text style={[styles.meta, { color: colors.mutedForeground }]}>Your latest completed matches will appear here for 12 hours.</Text>}
    <Text style={[styles.sectionHeading, { color: colors.foreground, marginTop: 20 }]}>Match history</Text>
    <Text style={[styles.meta, { color: colors.mutedForeground, marginTop: -5, marginBottom: 11 }]}>Your completed matches stay available here, even after they leave Recently played.</Text>
    {historyOnlyMatches.map(entry => <View key={`history-${entry.match.id}`} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}><View style={styles.recentHeading}><View style={{ flex: 1 }}><Text style={[styles.venue, { color: colors.foreground }]}>{entry.match.venueName}</Text><Text style={[styles.meta, { color: colors.mutedForeground }]}>{entry.match.neighborhood} · {formatRiyadhDate(entry.match.startsAt)} · {formatRiyadhTime(entry.match.startsAt)}</Text></View><Text style={[styles.finishedText, { color: colors.mutedForeground }]}>PLAYED</Text></View><View style={styles.finalScore}><Text style={[styles.scoreTeam, { color: '#FF5364' }]}>RED</Text><Text style={[styles.scoreNumber, { color: colors.foreground }]}>{entry.score.red}</Text><Text style={[styles.scoreDash, { color: colors.mutedForeground }]}>–</Text><Text style={[styles.scoreNumber, { color: colors.foreground }]}>{entry.score.blue}</Text><Text style={[styles.scoreTeam, { color: '#579BFF' }]}>BLUE</Text></View><Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/match-registration', params: { id: entry.match.id, view: 'played' } })} style={[styles.historyButton, { borderColor: colors.border }]}><Text style={[styles.buttonText, { color: colors.foreground }]}>Open match details</Text><Feather name="arrow-up-right" size={15} color={colors.primary} /></Pressable></View>)}
    {historyNextOffset != null ? <Pressable accessibilityRole="button" accessibilityState={{ busy: historyLoading }} disabled={historyLoading} onPress={() => void loadMoreHistory()} style={[styles.historyButton, { borderColor: colors.border, opacity: historyLoading ? .6 : 1 }]}><Text style={[styles.buttonText, { color: colors.primary }]}>{historyLoading ? 'Loading older matches…' : 'Show older matches'}</Text></Pressable> : null}
    </>}
  </Screen>{qr ? <CheckInQrModal value={qr.value} venue={qr.venue} player={qr.player} pitchSlot={qr.pitchSlot} expiresAt={qr.expiresAt} testOnly={qr.testOnly} onClose={() => setQr(null)} /> : null}</>;
}
const matchViewStyles = StyleSheet.create({
  matchTabs: { flexDirection: 'row', gap: 4, padding: 4, borderWidth: 1, borderRadius: 15, marginTop: 6, marginBottom: 14 },
  matchTab: { flex: 1, minHeight: 42, borderRadius: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 8 },
  matchTabText: { fontSize: 12, fontWeight: '800' },
  matchDetailsButton: { minHeight: 43, borderWidth: 1, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 13, marginTop: 11, marginBottom: 2 },
  matchDetailsButtonText: { fontSize: 12, fontWeight: '900' },
});
const photoStyles = StyleSheet.create({ wrap: { height: 196, borderRadius: 17, overflow: 'hidden', marginBottom: 14, backgroundColor: '#10231A' }, image: { height: 196, justifyContent: 'flex-start' }, shade: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(18,10,51,0.16)' }, photoCount: { alignSelf: 'flex-end', color: '#FFFFFF', backgroundColor: 'rgba(18,10,51,0.76)', fontSize: 10, fontWeight: '800', overflow: 'hidden', borderRadius: 15, paddingHorizontal: 9, paddingVertical: 5, margin: 10 }, dots: { position: 'absolute', bottom: 7, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', alignItems: 'center' }, dotHit: { minWidth: 30, minHeight: 28, alignItems: 'center', justifyContent: 'center' }, dot: { width: 7, height: 7, borderRadius: 4 } });

function RatingStars({ value, onChange }: { value: number; onChange: (rating: number) => void }) {
  const colors = useColors();
  return <View style={styles.ratingStars}>{[1, 2, 3, 4, 5].map(star => <Pressable key={star} accessibilityRole="button" accessibilityLabel={`Rate ${star} out of 5 stars`} accessibilityState={{ selected: value === star }} onPress={() => onChange(star)} style={styles.ratingStarHit}><Feather name="star" size={24} color={star <= value ? '#F5C451' : colors.mutedForeground} /></Pressable>)}</View>;
}
const styles = StyleSheet.create({ pageTitle: { fontSize: 27, lineHeight: 33, fontWeight: '800', marginTop: 7, marginBottom: 6 }, sectionHeadingRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 8, marginBottom: 10 }, sectionHeading: { fontSize: 17, fontWeight: '900' }, recentHeading: { flexDirection: 'row', alignItems: 'center', gap: 7 }, finishedPill: { minHeight: 25, borderRadius: 16, paddingHorizontal: 9, justifyContent: 'center' }, finishedText: { fontSize: 8, fontWeight: '900', letterSpacing: .7 }, finalScore: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 11, marginVertical: 10 }, scoreTeam: { fontSize: 9, fontWeight: '900', letterSpacing: .8 }, scoreNumber: { fontSize: 31, lineHeight: 38, fontWeight: '900', fontVariant: ['tabular-nums'] }, scoreDash: { fontSize: 17, fontWeight: '800' }, recentEvent: { minHeight: 29, flexDirection: 'row', alignItems: 'center', gap: 7 }, historyButton: { minHeight: 48, borderWidth: 1, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 12, marginTop: 12 }, alertButton: { minHeight: 50, borderWidth: 1, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: 10, paddingHorizontal: 13, marginBottom: 14 }, alertButtonText: { flex: 1, fontSize: 13, fontWeight: '800' }, notice: { borderWidth: 1, borderRadius: 14, padding: 13, flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 }, noticeText: { flex: 1, fontSize: 13, lineHeight: 19 }, card: { borderWidth: 1, borderRadius: 18, padding: 13, marginBottom: 14 }, venue: { fontSize: 16, fontWeight: '800' }, meta: { fontSize: 11, marginTop: 6, lineHeight: 17 }, paymentStatus: { fontSize: 10, fontWeight: '800', marginTop: 7 }, ratingBox: { borderWidth: 1, borderRadius: 16, padding: 14, marginTop: 13 }, ratingTitle: { fontSize: 15, fontWeight: '900', marginBottom: 9 }, ratingLabel: { fontSize: 11, fontWeight: '900', letterSpacing: .3, marginTop: 4 }, ratingStars: { flexDirection: 'row', alignItems: 'center', marginLeft: -7, marginTop: 2 }, ratingStarHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, ratingSubmit: { minHeight: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 8 }, ratingThanks: { fontSize: 12, fontWeight: '700', marginTop: 12 }, status: { alignSelf: 'flex-start', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 7, marginTop: 12 }, statusText: { fontSize: 10, fontWeight: '800' }, button: { minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 12 }, buttonText: { fontSize: 13, fontWeight: '800' }, cancel: { minHeight: 46, borderWidth: 1, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 8 }, cancelText: { fontSize: 12, fontWeight: '700' }, error: { fontSize: 12, marginBottom: 10 }, modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.78)', justifyContent: 'center', alignItems: 'center', padding: 22 }, qrCard: { width: '100%', maxWidth: 360, alignItems: 'center', borderWidth: 1, borderRadius: 18, padding: 22 }, qrTitle: { fontSize: 21, fontWeight: '800' }, qrVenue: { fontSize: 13, marginTop: 6, marginBottom: 18 }, qrFallback: { fontSize: 11, lineHeight: 16, textAlign: 'center', marginTop: 8, marginBottom: 2 } });

