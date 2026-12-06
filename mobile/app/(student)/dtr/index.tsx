// app/(student)/dtr/index.tsx
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState, useEffect } from "react";
import {
  Modal,
  Switch,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  ScrollView,
  TouchableOpacity,
  View,
  ActivityIndicator,
  Alert,
} from "react-native";

import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../../../src/context/ThemeContext";
import { useAutoHideTab } from "../../../src/hooks/useAutoHideTab";
import { dtrService, DTR, DTRSummary } from "../../../src/services/dtr.service";
import { usePaginatedData } from "../../../src/hooks/usePaginatedData";
import api from "../../../src/services/api";
import { StudentAbsenceRequests } from "../../../src/components/StudentAbsenceRequests";
import { useTodaySchedule } from "../../../src/hooks/useTodaySchedule";
import { TodaySchedule } from "../../../src/components/TodaySchedule";
import { SkeletonDTRList } from "../../../src/components/common/Skeleton";

const statusColors: Record<string, string> = {
  pending: "#F59E0B",
  submitted: "#3B82F6",
  approved: "#10B981",
  rejected: "#EF4444",
};

const statusIcons: Record<string, keyof typeof Ionicons.glyphMap> = {
  pending: "time-outline",
  submitted: "send-sharp",
  approved: "checkmark-circle-outline",
  rejected: "close-circle-outline",
};

const statusLabels: Record<string, string> = {
  pending: "Pending",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
};

export default function DTRScreen({ guest }: { guest?: { back: () => void; explain: (action: string) => void } } = {}) {
  const { absenceId } = useLocalSearchParams<{ absenceId?: string }>();
  const { colors, isDark } = useTheme();
  const { handleScroll } = useAutoHideTab();
  const { bottom } = useSafeAreaInsets();
  const [listHeight, setListHeight] = useState(0);
  const [scheduleRevision, setScheduleRevision] = useState(0);
  const today = useTodaySchedule(scheduleRevision, !guest);
  const deployed = Boolean(today.schedule && !['not_deployed', 'not_started'].includes(today.schedule.status));
  const [summary, setSummary] = useState<DTRSummary | null>(null);
  const [selectedFilter, setSelectedFilter] = useState<string>("all");
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportTerms, setExportTerms] = useState<{ academic_year: string; semester: string }[]>([]);
  const [exportTerm, setExportTerm] = useState<{ academic_year: string; semester: string } | null>(null);
  const [approvedOnly, setApprovedOnly] = useState(false);

  const filters = ["all", "pending", "submitted", "approved", "rejected"];

  // ✅ Pagination hook — backend now returns { items, total, page, limit, total_pages }
  const {
    data: dtrs,
    loadNext,
    refresh,
    isLoading,
    isRefreshing,
    hasMore,
  } = usePaginatedData<DTR>(
    async (page, limit) => {
      if (guest) return { data: [], total: 0 };
      const response = await api.get(`/dtr/?page=${page}&limit=${limit}`);
      return {
        data: response.data.items ?? [],
        total: response.data.total ?? 0,
      };
    },
    {
      initialPage: 1,
      initialLimit: 10,
      autoLoad: true,
      key: "dtr",
    }
  );

  // ✅ Fetch summary separately
  useEffect(() => {
    fetchSummary();
  }, []);

  const fetchSummary = async () => {
    if (guest) return;
    try {
      const summaryData = await dtrService.getDTRSummary();
      setSummary(summaryData);
    } catch (error) {
      console.error("Error fetching summary:", error);
    }
  };

  const handleExport = async () => {
    if (guest) return guest.explain('Export attendance');
    setExporting(true);
    try {
      const { data } = await api.get('/excel/export/dtr/terms');
      setExportTerms(data.items);
      setExportTerm(data.items.find((item: { academic_year: string; semester: string }) =>
        item.academic_year === data.current.academic_year && item.semester === data.current.semester) ?? data.items[0] ?? null);
      setExportOpen(true);
    } catch {
      Alert.alert('Could not load semesters', 'Please check your connection and try again.');
    } finally {
      setExporting(false);
    }
  };

  const downloadExport = async () => {
    if (!exportTerm) return;
    setExporting(true);
    try {
      await dtrService.exportDTRToPDF(exportTerm, approvedOnly);
      setExportOpen(false);
    } catch {
      // The service displays the export error.
    } finally {
      setExporting(false);
    }
  };

  const filteredDTRs = dtrs.filter((dtr) => {
    const matchesFilter = selectedFilter === "all" || dtr.status === selectedFilter;
    return matchesFilter;
  });

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  const formatTime = (timeString: string) => {
    if (!timeString) return "—";
    try {
      const time = new Date(`2000-01-01T${timeString}`);
      return time.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return timeString;
    }
  };

  const renderDTRCard = ({ item }: { item: DTR }) => (
    <TouchableOpacity
      style={[styles.dtrCard, { backgroundColor: colors.card }]}
      onPress={() => router.push(`/(student)/dtr/${item.id}` as any)}
      activeOpacity={0.7}
    >
      <View style={styles.cardHeader}>
        <View style={styles.cardLeft}>
          <View style={styles.dateRow}>
            <Text style={[styles.dateText, { color: colors.textPrimary }]}>
              {formatDate(item.date)}
            </Text>
          </View>
          <View style={styles.timeRow}>
            <View style={styles.timeItem}>
              <Ionicons
                name="log-in-outline"
                size={14}
                color={colors.textSecondary}
              />
              <Text style={[styles.timeText, { color: colors.textSecondary }]}>
                {item.time_in ? formatTime(item.time_in) : "—"}
              </Text>
            </View>
            <Ionicons
              name="arrow-forward-outline"
              size={14}
              color={colors.textSecondary}
            />
            <View style={styles.timeItem}>
              <Ionicons
                name="log-out-outline"
                size={14}
                color={colors.textSecondary}
              />
              <Text style={[styles.timeText, { color: colors.textSecondary }]}>
                {item.time_out ? formatTime(item.time_out) : "—"}
              </Text>
            </View>
          </View>
        </View>
        <View
          style={[
            styles.statusBadge,
            { backgroundColor: `${statusColors[item.status]}15` },
          ]}
        >
          <Ionicons
            name={statusIcons[item.status]}
            size={12}
            color={statusColors[item.status]}
            style={styles.statusIcon}
          />
          <Text
            style={[styles.statusText, { color: statusColors[item.status] }]}
          >
            {item.on_break ? 'On break' : item.company_status === 'disputed' ? 'Company disputed' : item.status === 'submitted' ? (item.company_status === 'confirmed' ? 'Coordinator review' : 'Company review') : statusLabels[item.status]}
          </Text>
        </View>
      </View>

      <View style={[styles.cardFooter, { borderTopColor: colors.border }]}>
        <View style={styles.footerItem}>
          <Ionicons name="time-outline" size={16} color={colors.textSecondary} />
          <Text style={[styles.footerText, { color: colors.textSecondary }]}>
            Total: {item.total_hours ? `${item.total_hours}h` : "—"}
          </Text>
        </View>
        {item.tasks_completed && (
          <View style={styles.footerItem}>
            <Ionicons
              name="checkbox-outline"
              size={16}
              color={colors.textSecondary}
            />
            <Text
              style={[styles.footerText, { color: colors.textSecondary }]}
              numberOfLines={1}
            >
              {item.tasks_completed}
            </Text>
          </View>
        )}
      </View>
    </TouchableOpacity>
  );

  const renderFilterChip = (filter: string) => (
    <TouchableOpacity
      key={filter}
      style={[
        styles.filterChip,
        {
          backgroundColor:
            selectedFilter === filter ? colors.accent : colors.card,
          borderColor:
            selectedFilter === filter ? colors.accent : colors.border,
        },
      ]}
      onPress={() => setSelectedFilter(filter)}
      activeOpacity={0.7}
    >
      <Text
        style={[
          styles.filterChipText,
          {
            color: selectedFilter === filter ? colors.onAccent : colors.textSecondary,
          },
        ]}
      >
        {filter.charAt(0).toUpperCase() + filter.slice(1)}
      </Text>
    </TouchableOpacity>
  );

  // ✅ Skeleton Loader — only on very first load
  if (isLoading && dtrs.length === 0) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <StatusBar
          style={isDark ? "light" : "dark"}
          backgroundColor={colors.background}
        />
        <View style={styles.header}>
          <View style={styles.backButton} />
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
            DTR Records
          </Text>
          <View style={styles.headerRight}>
            <View style={styles.exportButton} />
            <View style={styles.addButton} />
          </View>
        </View>
        <SkeletonDTRList count={5} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <Modal visible={exportOpen} transparent animationType="fade" onRequestClose={() => { if (!exporting) setExportOpen(false); }}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24 }}>
          <View accessibilityViewIsModal style={{ backgroundColor: colors.background, borderRadius: 20, padding: 20, maxHeight: '80%' }}>
            <Text style={{ color: colors.textPrimary, fontSize: 20, fontWeight: '700', marginBottom: 12 }}>Export DTR report</Text>
            <Text style={{ color: colors.textSecondary, marginBottom: 12 }}>Select a semester. Approved hours match Internship Progress.</Text>
            <ScrollView>
              {exportTerms.map(term => <TouchableOpacity key={`${term.academic_year}-${term.semester}`} accessibilityRole="radio"
                accessibilityState={{ checked: exportTerm?.academic_year === term.academic_year && exportTerm?.semester === term.semester }}
                disabled={exporting} onPress={() => setExportTerm(term)} style={{ paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Ionicons name={exportTerm?.academic_year === term.academic_year && exportTerm?.semester === term.semester ? 'radio-button-on' : 'radio-button-off'} size={22} color={colors.accent} />
                <Text style={{ color: colors.textPrimary, flexShrink: 1 }}>AY {term.academic_year} · Semester {term.semester}</Text>
              </TouchableOpacity>)}
            </ScrollView>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 12 }}>
              <Text style={{ flex: 1, color: colors.textPrimary }}>Approved entries only</Text>
              <Switch accessibilityLabel="Approved entries only" value={approvedOnly} onValueChange={setApprovedOnly} disabled={exporting} />
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 24 }}>
              <TouchableOpacity disabled={exporting} onPress={() => setExportOpen(false)} style={{ paddingVertical: 14 }}><Text style={{ color: colors.textPrimary }}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity disabled={exporting || !exportTerm} onPress={downloadExport} style={{ paddingVertical: 14 }}><Text style={{ color: colors.accent, fontWeight: '700' }}>{exporting ? 'Exporting…' : 'Export PDF'}</Text></TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      <StatusBar
        style={isDark ? "light" : "dark"}
        backgroundColor={colors.background}
      />

      <View style={styles.header}>
        <TouchableOpacity onPress={() => guest ? guest.back() : router.back()} style={styles.backButton}>
          <Ionicons
            name="arrow-back-outline"
            size={24}
            color={colors.textPrimary}
          />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
          DTR Records
        </Text>
        <View style={styles.headerRight}>
          <TouchableOpacity
            style={styles.exportButton}
            onPress={handleExport}
            disabled={exporting}
            activeOpacity={0.7}
          >
            {exporting ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Ionicons
                name="download-outline"
                size={24}
                color={dtrs.length === 0 ? colors.textSecondary : colors.primary}
              />
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.addButton}
            onPress={() => guest ? guest.explain('Clock in') : router.push("/(student)/dtr/new" as any)}
          >
            <Ionicons name="add-circle-outline" size={28} color={colors.accent} />
          </TouchableOpacity>
        </View>
      </View>

      <FlatList
        data={filteredDTRs}
        renderItem={renderDTRCard}
        keyExtractor={(item) => item.id}
        style={styles.recordsList}
        onLayout={event => setListHeight(event.nativeEvent.layout.height)}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: guest ? bottom + 10 : bottom + 102 },
          filteredDTRs.length === 0 && { minHeight: listHeight + 48 },
        ]}
        ListHeaderComponent={<>
          {summary && (
            <View style={[styles.statsContainer, { backgroundColor: colors.card }]}>
              <View style={styles.statItem}>
                <Text style={[styles.statValue, { color: colors.accent }]}>
                  {summary.total_entries}
                </Text>
                <Text style={[styles.statLabel, { color: colors.textSecondary }]}>
                  Total
                </Text>
              </View>
              <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
              <View style={styles.statItem}>
                <Text style={[styles.statValue, { color: "#10B981" }]}>
                  {summary.approved}
                </Text>
                <Text style={[styles.statLabel, { color: colors.textSecondary }]}>
                  Approved
                </Text>
              </View>
              <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
              <View style={styles.statItem}>
                <Text style={[styles.statValue, { color: "#F59E0B" }]}>
                  {summary.pending}
                </Text>
                <Text style={[styles.statLabel, { color: colors.textSecondary }]}>
                  Pending
                </Text>
              </View>
              <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
              <View style={styles.statItem}>
                <Text style={[styles.statValue, { color: "#3B82F6" }]}>
                  {summary.submitted}
                </Text>
                <Text style={[styles.statLabel, { color: colors.textSecondary }]}>
                  Submitted
                </Text>
              </View>
              <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
              <View style={[styles.statItem]}>
                <Text style={[styles.statValue, { color: "#EF4444" }]}>
                  {summary.rejected}
                </Text>
                <Text style={[styles.statLabel, { color: colors.textSecondary }]}>
                  Rejected
                </Text>
              </View>
            </View>
          )}

          <View style={styles.filtersWrapper}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.filtersContainer}>
                {filters.map(renderFilterChip)}
              </View>
            </ScrollView>
          </View>
          {guest ? <Text style={{ color: colors.textSecondary }}>Sign in to view your attendance schedule.</Text> : <TodaySchedule today={today} formatTime={formatTime} />}
          {!guest && !deployed && <Text style={{ color: colors.textSecondary, marginBottom: 12 }}>You can clock in on your confirmed start date after your coordinator approves deployment.</Text>}
          {!guest && <StudentAbsenceRequests active={deployed} revision={scheduleRevision} absenceId={absenceId} />}
        </>}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void refresh();
              setScheduleRevision(value => value + 1);
            }}
            tintColor={colors.accent}
          />
        }
        onScroll={filteredDTRs.length ? handleScroll : undefined}
        scrollEventThrottle={16}
        onEndReached={() => {
          if (hasMore && !isLoading && !isRefreshing) loadNext();
        }}
        onEndReachedThreshold={0.3}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Ionicons name="calendar-outline" size={64} color={colors.border} />
            <Text
              style={[styles.emptyStateTitle, { color: colors.textPrimary }]}
            >
              No DTR Records
            </Text>
            <Text
              style={[
                styles.emptyStateDescription,
                { color: colors.textSecondary },
              ]}
            >
              Start submitting your daily time records
            </Text>
            <TouchableOpacity
              style={[styles.emptyStateButton, { backgroundColor: colors.primary }, isDark && { backgroundColor: false ? colors.surfaceTertiary : colors.accent }]}
              onPress={() => guest ? guest.explain('Clock in') : router.push("/(student)/dtr/new" as any)}
            >
              <Text style={[styles.emptyStateButtonText, isDark && { color: (false ? colors.textSecondary : colors.onAccent) }]}>Submit DTR</Text>
            </TouchableOpacity>
          </View>
        }
        ListFooterComponent={
          isLoading && dtrs.length > 0 ? (
            <View style={styles.loaderContainer}>
              <ActivityIndicator size="small" color={colors.accent} />
            </View>
          ) : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  centerContent: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 0,
    paddingBottom: 12,
  },
  backButton: {
    padding: 4,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: "700",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  addButton: {
    padding: 4,
  },
  exportButton: {
    padding: 8,
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: "center",
    alignItems: "center",
  },
  statsContainer: {
    flexDirection: "row",
    marginBottom: 12,
    borderRadius: 12,
    padding: 12,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  statItem: {
    flex: 1,
    alignItems: "center",
  },
  statValue: {
    fontSize: 18,
    fontWeight: "700",
  },
  statLabel: {
    fontSize: 11,
    marginTop: 2,
  },
  statDivider: {
    width: 1,
    height: 30,
  },
  filtersWrapper: {
    paddingBottom: 12,
  },
  filtersContainer: {
    flexDirection: "row",
    gap: 8,
  },
  filterChip: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    marginRight: 8,
  },
  filterChipText: {
    fontSize: 13,
    fontWeight: "500",
  },
  recordsList: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 20,
    flexGrow: 1,
  },
  loaderContainer: {
    paddingVertical: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  dtrCard: {
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  cardLeft: {
    flex: 1,
  },
  dateRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
  },
  dateText: {
    fontSize: 16,
    fontWeight: "600",
  },
  timeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  timeItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  timeText: {
    fontSize: 14,
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    marginLeft: 8,
  },
  statusIcon: {
    marginRight: 4,
  },
  statusText: {
    fontSize: 11,
    fontWeight: "600",
  },
  cardFooter: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    gap: 12,
  },
  footerItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  footerText: {
    fontSize: 12,
  },
  emptyState: {
    alignItems: "center",
    paddingVertical: 60,
  },
  emptyStateTitle: {
    fontSize: 20,
    fontWeight: "700",
    marginTop: 16,
  },
  emptyStateDescription: {
    fontSize: 14,
    textAlign: "center",
    marginTop: 8,
    paddingHorizontal: 40,
  },
  emptyStateButton: {
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 20,
  },
  emptyStateButtonText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "600",
  },
});
