import { useNotificationRefresh } from '../../../src/hooks/useNotificationRefresh';
import { getStudentNotificationTarget, getStudentReminderRoute } from "../../../src/utils/studentReminderRoute";
// app/(student)/notifications/index.tsx
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState, useEffect, useRef } from "react";
import {
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ActivityIndicator,
  Alert,
} from "react-native";

import { useTheme } from "../../../src/context/ThemeContext";
import { useAutoHideTab } from "../../../src/hooks/useAutoHideTab";
import { notificationService, type Notification, type NotificationFilters } from "../../../src/services/notification.service";
import { SkeletonNotificationList } from "../../../src/components/common/Skeleton";

const statusOptions = [['all', 'All'], ['unread', 'Unread'], ['read', 'Read']] as const;
const categoryOptions = [
  ['all', 'All categories'],
  ['application', 'Applications'],
  ['document', 'Documents'],
  ['dtr', 'Attendance / DTR'],
  ['journal', 'Weekly journals'],
  ['announcement', 'Announcements'],
  ['system', 'System updates'],
] as const;

const getNotificationIcon = (type: string): keyof typeof Ionicons.glyphMap => {
  switch (type) {
    case 'application':
      return 'briefcase-outline';
    case 'dtr':
      return 'calendar-outline';
    case 'journal':
      return 'book-outline';
    case 'document':
      return 'document-text-outline';
    case 'system':
    default:
      return 'notifications-outline';
  }
};

const getNotificationColor = (type: string, colors: any): string => {
  switch (type) {
    case 'application':
      return colors.accent;
    case 'dtr':
      return '#10B981';
    case 'journal':
      return '#F59E0B';
    case 'document':
      return '#0EA5E9';
    case 'system':
    default:
      return colors.textSecondary;
  }
};

const getTimeAgo = (dateString: string): string => {
  const now = new Date();
  const date = new Date(dateString);
  const diff = now.getTime() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
};

export default function NotificationsScreen({ guest }: { guest?: { back: () => void; explain: (action: string) => void } } = {}) {
  const { colors, isDark } = useTheme();
  const { handleScroll } = useAutoHideTab();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState<NotificationFilters>({ status: 'all', category: 'all' });
  const [listLoading, setListLoading] = useState(false);
  const currentQuery = useRef({ page, filters });
  currentQuery.current = { page, filters };
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; ++sequence.current; }; }, []);
  useNotificationRefresh(() => fetchNotifications());
  useEffect(() => { void fetchNotifications(); }, [page, filters]);

  const fetchNotifications = async () => {
    const seq = ++sequence.current;
    try {
      if (guest) return;
      const { page, filters } = currentQuery.current;
      const [data, count] = await Promise.all([
        notificationService.getNotifications(page * 30, 31, filters),
        notificationService.getNotificationCount(),
      ]);
      if (!mounted.current || seq !== sequence.current) return;
      setError('');
      setNotifications(data);
      setUnreadCount(count.unread);
    } catch (error) {
      if (mounted.current && seq === sequence.current) setError('Unable to load notifications. Pull down to retry.');
    } finally {
      if (mounted.current && seq === sequence.current) { setLoading(false); setRefreshing(false); setListLoading(false); }
    }
  };

  async function onRefresh() {
    setRefreshing(true);
    await fetchNotifications();
  }

  function changeFilters(next: NotificationFilters) {
    if (next.status === filters.status && next.category === filters.category) return;
    sequence.current += 1;
    setNotifications([]);
    setError("");
    setListLoading(true);
    setPage(0);
    setFilters(next);
  }

  function changePage(next: number) {
    sequence.current += 1;
    setNotifications([]);
    setError("");
    setListLoading(true);
    setPage(next);
  }

  function filterChip(label: string, selected: boolean, onPress: () => void) {
    return <TouchableOpacity key={label} accessibilityRole="button"
      accessibilityState={{ selected }} onPress={onPress}
      style={[styles.filterChip, {
        backgroundColor: selected ? colors.accent + '18' : colors.card,
        borderColor: selected ? colors.accent : colors.border,
      }]}>
      <Text style={{ color: selected ? colors.accent : colors.textPrimary }}>{label}</Text>
    </TouchableOpacity>;
  }

  const handleMarkAsRead = async (notificationId: string) => {
    try {
      await notificationService.markAsRead(notificationId);
      await fetchNotifications();
    } catch (error) {
      Alert.alert('Unable to update', 'Please retry marking this notification as read.');
    }
  };

  const handleMarkAllAsRead = async () => {
    try {
      await notificationService.markAllAsRead();
      await fetchNotifications();
    } catch (error) {
      Alert.alert('Unable to update', 'Please retry marking notifications as read.');
    }
  };

  const handleDelete = async (notificationId: string) => {
    Alert.alert(
      'Delete Notification',
      'Are you sure you want to delete this notification?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await notificationService.deleteNotification(notificationId);
              await fetchNotifications();
            } catch (error) {
              Alert.alert('Unable to delete', 'Please try again.');
            }
          },
        },
      ]
    );
  };

  const renderNotificationItem = ({ item }: { item: Notification }) => {
    const color = getNotificationColor(item.type, colors);
    return (
      <TouchableOpacity
        style={[
          styles.notificationItem,
          { 
            backgroundColor: colors.card,
            borderLeftColor: !item.is_read ? colors.primary : 'transparent',
          },
          !item.is_read && styles.unreadItem,
        ]}
        onPress={() => {
          const target = getStudentNotificationTarget(item.data);
          if (target) {
            if (target.pathname === '/(student)/dtr/[id]' && !item.is_read) void handleMarkAsRead(item.id);
            router.push(target);
            return;
          }
          if (!item.is_read) {
            handleMarkAsRead(item.id);
          }
          const reminderRoute = getStudentReminderRoute(item.data) ?? ({application: '/(student)/applications', document: '/(student)/documents', dtr: '/(student)/dtr', journal: '/(student)/journals'} as Record<string,string>)[item.type];
          if (reminderRoute) {
            Alert.alert(item.title, item.message, [
              { text: "Close", style: "cancel" },
              { text: "Open section", onPress: () => reminderRoute === '/(student)/applications/new'
                ? router.push({ pathname: reminderRoute, params: { companyRequests: item.id } })
                : router.push(reminderRoute as never) },
            ]);
          } else { Alert.alert(item.title, item.message); }
        }}
        activeOpacity={0.7}
      >
        <View style={[styles.iconContainer, { backgroundColor: `${color}15` }]}>
          <Ionicons name={getNotificationIcon(item.type)} size={24} color={color} />
        </View>
        <View style={styles.contentContainer}>
          <Text style={[styles.title, { color: colors.textPrimary }, !item.is_read && { fontWeight: '700' }]}>
            {item.title}
          </Text>
          <Text style={[styles.message, { color: colors.textSecondary }]} numberOfLines={2}>
            {item.message}
          </Text>
          <Text style={[styles.time, { color: colors.textSecondary }]}>
            {getTimeAgo(item.created_at)}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.deleteButton}
          onPress={() => handleDelete(item.id)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Ionicons name="close-outline" size={20} color={colors.textSecondary} />
        </TouchableOpacity>
      </TouchableOpacity>
    );
  };

  const renderEmpty = () => (
    <View style={styles.emptyContainer}>
      <Ionicons name="notifications-off-outline" size={64} color={colors.border} />
      <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>{guest ? 'Sign in to view notifications' : 'No Notifications'}</Text>
      <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
        {filters.status !== 'all' || filters.category !== 'all'
          ? 'No notifications match these filters.'
          : "You're all caught up! New notifications will appear here."}
      </Text>
    </View>
  );

  // ✅ Skeleton Loader
  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />
        <View style={styles.header}>
          <View style={styles.backButton} />
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>Notifications</Text>
          <View style={styles.markAllButton} />
        </View>
        <SkeletonNotificationList count={5} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />

      <View style={styles.header}>
        <TouchableOpacity onPress={() => guest ? guest.back() : router.back()} style={styles.backButton}>
          <Ionicons name="arrow-back-outline" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>Notifications</Text>
        {unreadCount > 0 && (
          <TouchableOpacity style={styles.markAllButton} onPress={handleMarkAllAsRead}>
            <Text style={[styles.markAllText, { color: colors.accent }]}>Mark all read</Text>
          </TouchableOpacity>
        )}
      </View>

      {unreadCount > 0 && (
        <View style={[styles.unreadBanner, { backgroundColor: `${colors.primary}10` }]}>
          <Text style={[styles.unreadBannerText, { color: colors.accent }]}>
            You have {unreadCount} unread notification{unreadCount > 1 ? 's' : ''}
          </Text>
        </View>
      )}

      {!!error && <Text accessibilityRole="alert" style={{color: colors.error, padding: 16}}>{error}</Text>}
      <View style={{flexDirection: 'row', padding: 16, gap: 24}}>
        <TouchableOpacity onPress={() => guest ? guest.explain('Notification preferences') : router.push('/(student)/notifications/preferences')}><Text style={{color: colors.accent, fontWeight: '700'}}>Preferences</Text></TouchableOpacity>
      </View>
      {!guest && <View style={styles.filters}>
        <View style={styles.filterRow}>
          {statusOptions.map(([value, label]) => filterChip(label, filters.status === value,
            () => changeFilters({ ...filters, status: value })))}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {categoryOptions.map(([value, label]) => filterChip(label, filters.category === value,
            () => changeFilters({ ...filters, category: value })))}
        </ScrollView>
      </View>}
      <FlatList
        data={listLoading ? [] : notifications.slice(0, 30)}
        renderItem={renderNotificationItem}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />
        }
        onScroll={handleScroll}
        scrollEventThrottle={16}
        ListEmptyComponent={listLoading ? <ActivityIndicator color={colors.accent} style={styles.filterLoading} accessibilityLabel="Loading notifications" /> : renderEmpty}
        ListFooterComponent={!listLoading && !guest && (page > 0 || notifications.length > 30) ? <View style={styles.pageButtons}>
          <TouchableOpacity accessibilityRole="button" disabled={page === 0} onPress={() => changePage(page - 1)}>
            <Text style={{ color: page === 0 ? colors.textTertiary : colors.accent }}>Previous</Text>
          </TouchableOpacity>
          <Text style={{ color: colors.textSecondary }}>Page {page + 1}</Text>
          <TouchableOpacity accessibilityRole="button" disabled={notifications.length <= 30} onPress={() => changePage(page + 1)}>
            <Text style={{ color: notifications.length <= 30 ? colors.textTertiary : colors.accent }}>Next</Text>
          </TouchableOpacity>
        </View> : null}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  filters: { paddingHorizontal: 16, paddingBottom: 12, gap: 8 },
  filterRow: { flexDirection: 'row', gap: 8 },
  filterChip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 20, borderWidth: 1 },
  filterLoading: { marginVertical: 28 },
  pageButtons: { flexDirection: 'row', justifyContent: 'space-between', padding: 20 },
  container: {
    flex: 1,
  },
  centerContent: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 0,
    paddingBottom: 12,
  },
  backButton: {
    padding: 4,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
  },
  markAllButton: {
    padding: 4,
  },
  markAllText: {
    fontSize: 13,
    fontWeight: '600',
  },
  unreadBanner: {
    paddingHorizontal: 20,
    paddingVertical: 8,
    marginHorizontal: 20,
    marginBottom: 12,
    borderRadius: 8,
  },
  unreadBannerText: {
    fontSize: 13,
    fontWeight: '500',
    textAlign: 'center',
  },
  listContent: {
    paddingHorizontal: 20,
    paddingBottom: 10,
    flexGrow: 1,
  },
  listFooter: {
    height: 80,
  },
  notificationItem: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    shadowColor: '#000000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  unreadItem: {
    borderLeftWidth: 4,
  },
  iconContainer: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  contentContainer: {
    flex: 1,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 2,
  },
  message: {
    fontSize: 13,
    lineHeight: 18,
  },
  time: {
    fontSize: 11,
    marginTop: 4,
    opacity: 0.7,
  },
  deleteButton: {
    padding: 4,
    marginLeft: 8,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginTop: 16,
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 8,
    paddingHorizontal: 40,
  },
});
