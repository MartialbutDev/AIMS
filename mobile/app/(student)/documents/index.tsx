import { documentTypeName, type StudentDocumentFeedback } from "../../../src/utils/documentFeedback";
// app/(student)/documents/index.tsx
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState, useCallback } from "react";
import {
  ActivityIndicator,
  SectionList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { openPrivateFile } from "../../../src/services/privateFile.service";
import { useTheme } from "../../../src/context/ThemeContext";
import { useAutoHideTab } from "../../../src/hooks/useAutoHideTab";
import api from "../../../src/services/api";
import { BASE_URL } from "../../../src/config/env";
import { SkeletonDocumentList } from "../../../src/components/common/Skeleton";

const documentGroups = [
  { title: 'Application', types: ['resume', 'application_letter'] },
  { title: 'Pre-deployment', types: ['orientation', 'waiver', 'medical_certificate', 'internship_plan_contract', 'internship_plan', 'internship_contract'] },
  { title: 'Placement and completion records', types: ['endorsement_letter', 'acceptance_letter', 'certificate_of_completion'] },
] as const;
const groupFor = (type: string) => documentGroups.find(group => group.types.some(value => value === type))?.title || 'Other documents';

interface Document {
  student_feedback?: StudentDocumentFeedback;
  id: string;
  type: string;
  description: string;
  original_filename?: string;
  verification_status: string;
  academic_year?: string | null;
  semester?: string | null;
  version_status?: string;
  version_label?: string;
  is_current_approved?: boolean;
  current_approved_id?: string | null;
  created_at: string;
  file_path?: string;


}

// ✅ Per-type icons
const TYPE_ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  resume: "person-outline",
  application_letter: "mail-outline",
  orientation: "school-outline",
  waiver: "document-text-outline",
  medical_certificate: "medkit-outline",
  internship_plan: "clipboard-outline",
  insurance: "shield-checkmark-outline",
  endorsement_letter: "ribbon-outline",
  acceptance_letter: "checkmark-done-outline",
  certificate_of_completion: "trophy-outline",
  requirements: "list-outline",
  internship_contract: "document-text-outline",
  internship_plan_contract: "document-text-outline",
  document: "document-outline",
  transcript: "school-outline",
  user_id: "card-outline",
};

// ✅ Three-tier status: All / Verified / Pending / Rejected
const FILTERS = [
  { value: "all", label: "All" },
  { value: "current_approved", label: "Approved" },
  { value: "pending", label: "Pending" },
  { value: "pending_replacement", label: "Replacements" },
  { value: "superseded", label: "History" },
  { value: "revoked", label: "Revoked" },
  { value: "rejected", label: "Rejected" },
  { value: "hidden", label: "Hidden" },
];

// ✅ Status → color mapping
const STATUS_COLORS = {
  verified: "#10B981", // green
  pending: "#F59E0B",  // amber
  rejected: "#EF4444", // red
};

// ✅ Robust date parser — handles ISO strings, with/without timezone
const parseDate = (value?: string | null): number => {
  if (!value) return 0;
  // Fix the common case where backend returns a datetime without timezone
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const t = new Date(normalized).getTime();
  return isNaN(t) ? 0 : t;
};

interface DocumentDeadline {
  document_type: string;
  label: string;
  due_date: string;
  status: string;
  urgency: 'due_soon' | 'overdue' | null;
}

const deadlineLabels: Record<string, string> = {
  due_soon: 'Due soon', overdue: 'Overdue', missing: 'Missing', pending: 'Pending review',
  rejected: 'Needs correction', approval_revoked: 'Needs correction', verified: 'Approved', awaiting_acceptance: 'Awaiting company acceptance',
};

export default function DocumentsScreen({ guest }: { guest?: { explain: (action: string) => void; applications: () => void; completion: () => void } } = {}) {
  const { colors, isDark } = useTheme();
  const { handleScroll } = useAutoHideTab();
  const insets = useSafeAreaInsets();
  const [actionDocument, setActionDocument] = useState<Document | null>(null);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [deadlines, setDeadlines] = useState<DocumentDeadline[]>([]);
  const fetchDeadlines = useCallback(async () => {
    if (guest) return;
    try {
      const response = await api.get<{ items: DocumentDeadline[] }>('/document-deadlines/my');
      setDeadlines(response.data.items);
    } catch { /* Preserve the last verified deadlines if a refresh fails. */ }
  }, [guest]);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedFilter, setSelectedFilter] = useState<string>("all");
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [hiddenStorageKey, setHiddenStorageKey] = useState<string | null>(null);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const retainedVersion = actionDocument?.verification_status === 'verified' || actionDocument?.version_status === 'revoked';

  const fetchDocuments = useCallback(async () => {
    try {
      if (guest) return;
      const response = await api.get("/documents/");
      setDocuments(response.data);
      setHiddenStorageKey(null);
      setHiddenIds([]);
      try {
        const storedUser = await SecureStore.getItemAsync("user");
        const userId = storedUser ? JSON.parse(storedUser)?.id : null;
        if (typeof userId === "string" && userId) {
          const key = `aims:hidden-documents:${BASE_URL}:${userId}`;
          const saved = await AsyncStorage.getItem(key);
          const ids: unknown = saved ? JSON.parse(saved) : [];
          setHiddenIds(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
          setHiddenStorageKey(key);
        }
      } catch (error) {
        console.error("Could not load hidden document preferences:", error);
      }
    } catch (error) {
      console.error("Error fetching documents:", error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [guest]);

  useFocusEffect(useCallback(() => { void fetchDocuments(); void fetchDeadlines(); }, [fetchDocuments, fetchDeadlines]));

  const onRefresh = () => {
    setRefreshing(true);
    void fetchDeadlines();
    fetchDocuments();
  };

  // ✅ Sort newest first (top) → oldest last (bottom)
  //    Then apply the status filter on top of the sorted list.
  const sortedDocuments = [...documents].sort(
    (a, b) => parseDate(b.created_at) - parseDate(a.created_at)
  );

  const visibleDocuments = sortedDocuments.filter((document) => !hiddenIds.includes(document.id));
  const hiddenDocuments = sortedDocuments.filter((document) => hiddenIds.includes(document.id));
  const filteredDocuments = selectedFilter === "hidden"
    ? hiddenDocuments
    : selectedFilter === "all"
      ? visibleDocuments
      : visibleDocuments.filter((d) => (d.version_status || d.verification_status) === selectedFilter);

  const changeVisibility = async (document: Document) => {
    if (!hiddenStorageKey || savingVisibility) return;
    const isHidden = hiddenIds.includes(document.id);
    const next = isHidden ? hiddenIds.filter((id) => id !== document.id) : [...hiddenIds, document.id];
    setSavingVisibility(true);
    try {
      await AsyncStorage.setItem(hiddenStorageKey, JSON.stringify(next));
      setHiddenIds(next);
      setActionDocument(null);
    } catch {
      Alert.alert("Could not save preference", "Please try again. Your document has not changed.");
    } finally {
      setSavingVisibility(false);
    }
  };

  const confirmVisibility = (document: Document) => {
    if (hiddenIds.includes(document.id)) {
      void changeVisibility(document);
      return;
    }
    Alert.alert("Hide document?", "This hides the file from your document list on this device. Approvals, application attachments, and coordinator access stay unchanged. Restore it anytime from the Hidden filter.", [
      { text: "Cancel", style: "cancel" },
      { text: "Hide", onPress: () => void changeVisibility(document) },
    ]);
  };

  const getStatusColor = (status: string) => {
    if (isDark) return ({ verified: colors.approved, pending: colors.pending, rejected: colors.rejected } as Record<string, string>)[status] || colors.pending;
    return STATUS_COLORS[status as keyof typeof STATUS_COLORS] || "#F59E0B";
  };

  const getStatusIcon = (status: string): keyof typeof Ionicons.glyphMap => {
    switch (status) {
      case "verified":
        return "checkmark-circle-outline";
      case "rejected":
        return "close-circle-outline";
      case "pending":
      default:
        return "time-outline";
    }
  };

  const getTypeIcon = (type: string): keyof typeof Ionicons.glyphMap => {
    return TYPE_ICONS[type.toLowerCase()] || "document-text-outline";
  };

  const deleteDocument = async (document: Document) => {
    setDeletingId(document.id);
    try {
      await api.delete(`/documents/${encodeURIComponent(document.id)}`);
      setDocuments((current) => current.filter((item) => item.id !== document.id));
      Alert.alert("Document deleted", "Your upload has been removed.");
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
      Alert.alert("Could not delete document", typeof detail === "string"
        ? detail : "Check your connection and try again.");
    } finally {
      setDeletingId(null);
    }
  };

  const confirmDelete = (document: Document) => {
    Alert.alert("Delete document?", `Remove ${document.original_filename || documentTypeName(document.type)}? This cannot be undone. Documents already used or reviewed must be retained.`, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => void deleteDocument(document) },
    ]);
  };

  const handlePreview = async (document: Document) => {
    try {
      await openPrivateFile(`/documents/${encodeURIComponent(document.id)}/image`, "document");
    } catch (error) {
      Alert.alert("Couldn’t open document", error instanceof Error ? error.message : "Please try again.");
    }
  };

  // ✅ Skeleton on first load
  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <StatusBar
          style={isDark ? "light" : "dark"}
          backgroundColor={colors.background}
        />
        <View style={styles.header}>
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
            My Documents
          </Text>
          <View style={styles.uploadButton} />
        </View>
        <SkeletonDocumentList count={5} />
      </View>
    );
  }

  const renderDocument = ({ item }: { item: Document }) => {
    const displayStatus = item.version_status?.startsWith("pending") ? "pending" : item.verification_status;
    const statusColor = item.version_status === "superseded" ? colors.textSecondary : getStatusColor(displayStatus);
    const displayName = documentTypeName(item.type).toUpperCase();
    const subtitle = item.original_filename || item.description || null;
    const typeIcon = getTypeIcon(item.type);

    return (
      <TouchableOpacity
        style={[styles.documentCard, { backgroundColor: colors.card }]}
        onPress={() => router.push(`/(student)/documents/${item.id}` as any)}
        activeOpacity={0.7}
      >
        <View
          style={[
            styles.documentIcon,
            { backgroundColor: `${colors.primary}10` },
          ]}
        >
          <Ionicons name={typeIcon} size={24} color={colors.accent} />
        </View>

        <View style={styles.documentInfo}>
          <Text
            style={[styles.documentType, { color: colors.textPrimary }]}
            numberOfLines={1}
          >
            {displayName}
          </Text>
          {subtitle ? (
            <Text
              style={[
                styles.documentDescription,
                { color: colors.textSecondary },
              ]}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
          ) : null}
          <Text style={[styles.documentDate, { color: colors.textSecondary }]}>
            {new Date(item.created_at).toLocaleDateString()}
          </Text>
          {item.student_feedback && <Text style={[styles.documentDescription, { color: colors.textSecondary, marginTop: 6 }]} numberOfLines={2}>{item.student_feedback.reason}</Text>}
          {item.academic_year && <Text style={[styles.documentDate, { color: colors.textSecondary }]}>AY {item.academic_year}{item.semester ? ` · Semester ${item.semester}` : ''}</Text>}
          <View
            style={[styles.statusBadge, { alignSelf: "flex-start", marginTop: 7 }, { backgroundColor: `${statusColor}15` }]}
          >
            <Ionicons
              name={item.version_status === "superseded" ? "archive-outline" : getStatusIcon(displayStatus)}
              size={12}
              color={statusColor}
              style={styles.statusIcon}
            />
            <Text style={[styles.statusText, { color: statusColor }]}>
              {item.version_label || item.verification_status}
            </Text>
          </View>


        </View>

        <View style={styles.documentActions}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Options for ${item.original_filename || documentTypeName(item.type)}`}
            accessibilityState={{ disabled: deletingId !== null, expanded: actionDocument?.id === item.id, busy: deletingId === item.id }}
            disabled={deletingId !== null}
            style={[styles.optionsButton, { opacity: deletingId !== null ? 0.5 : 1 }]}
            onPress={(event) => { event.stopPropagation(); setActionDocument(item); }}
          >
            {deletingId === item.id ? <ActivityIndicator size="small" color={colors.accent} />
              : <Ionicons name="ellipsis-vertical" size={22} color={colors.textSecondary} />}
          </TouchableOpacity>

        </View>
      </TouchableOpacity>
    );
  };

  const renderFilterChip = (filter: { value: string; label: string }) => {
    const isActive = selectedFilter === filter.value;
    const count =
      filter.value === "hidden" ? hiddenDocuments.length
        : filter.value === "all" ? visibleDocuments.length
        : visibleDocuments.filter((d) => (d.version_status || d.verification_status) === filter.value).length;

    return (
      <TouchableOpacity
        key={filter.value}
        style={[
          styles.filterChip,
          {
            backgroundColor: isActive ? colors.accent : colors.card,
            borderColor: isActive ? colors.accent : colors.border,
          },
        ]}
        onPress={() => setSelectedFilter(filter.value)}
        activeOpacity={0.7}
      >
        <Text
          style={[
            styles.filterChipText,
            { color: isActive ? colors.onAccent : colors.textSecondary },
          ]}
        >
          {filter.label}
        </Text>
        {filter.value !== "all" && count > 0 && (
          <View
            style={[
              styles.filterCountBadge,
              {
                backgroundColor: isActive
                  ? "rgba(255,255,255,0.25)"
                  : `${colors.accent}15`,
              },
            ]}
          >
            <Text
              style={[
                styles.filterCountText,
                { color: isActive ? colors.onAccent : colors.accent },
              ]}
            >
              {count}
            </Text>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar
        style={isDark ? "light" : "dark"}
        backgroundColor={colors.background}
      />

      <View style={styles.header}>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
          My Documents
        </Text>
        <TouchableOpacity
          style={styles.uploadButton}
          onPress={() => guest ? guest.explain('Upload document') : router.push("/(student)/documents/upload")}
        >
          <Ionicons name="add-circle-outline" size={28} color={colors.accent} />
        </TouchableOpacity>
      </View>

      <TouchableOpacity accessibilityRole="button" onPress={() => guest ? guest.explain('Official forms') : router.push("/(student)/documents/templates" as never)} style={{ marginHorizontal: 20, marginBottom: 14, padding: 16, borderRadius: 14, backgroundColor: isDark ? colors.card : "#0b0b2f", borderWidth: isDark ? 1 : 0, borderColor: colors.border, flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Ionicons name="download-outline" size={24} color="#ffc629" />
        <View style={{ flex: 1 }}><Text style={{ color: "#fff", fontWeight: "700", fontSize: 14 }}>Approved CITC forms</Text><Text style={{ color: "#d4d4e7", fontSize: 12, marginTop: 4 }}>Templates, instructions and submission deadlines</Text></View>
        <Ionicons name="chevron-forward" size={18} color="#ffc629" />
      </TouchableOpacity>

      <Text style={{ color: colors.textSecondary, fontSize: 12, lineHeight: 19, marginHorizontal: 20, marginBottom: 14 }}>Your approved file stays active while a replacement is checked. Submitted applications keep their original attachments.</Text>
      {/* Filter chips */}
      {documents.length > 0 && (
        <View style={styles.filtersWrapper}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filtersContainer}
          >
            {FILTERS.map(renderFilterChip)}
          </ScrollView>
        </View>
      )}

      <SectionList
        sections={[...documentGroups.map(group => group.title), 'Other documents'].map(title => ({
          title, data: filteredDocuments.filter(document => groupFor(document.type) === title),
        })).filter(section => section.data.length)}
        stickySectionHeadersEnabled={false}
        renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={{ color: colors.textPrimary, fontSize: 16, fontWeight: '700', marginVertical: 10 }}>{section.title}</Text>}
        ListHeaderComponent={<View style={{ gap: 8, marginBottom: 12 }}>
          {guest && <Text style={{ color: colors.textSecondary }}>Sign in to view or upload your documents.</Text>}
          {!!deadlines.length && <View style={{ padding: 14, gap: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
            <Text accessibilityRole="header" style={{ color: colors.textPrimary, fontWeight: '700' }}>Submission deadlines</Text>
            {deadlines.map(item => <View key={item.document_type} style={{ gap: 4 }}>
              <Text style={{ color: colors.textPrimary, fontWeight: '600' }}>{item.label}</Text>
              <Text style={{ color: colors.textSecondary }}>{deadlineLabels[item.status] ?? 'Check document status'}{item.urgency ? ` · ${deadlineLabels[item.urgency]}` : ''} · Due {new Date(item.due_date + 'T12:00:00Z').toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Asia/Manila' })}</Text>
              {['missing', 'rejected', 'approval_revoked'].includes(item.status) && <TouchableOpacity accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => item.document_type === 'acceptance_letter'
                ? router.push('/(student)/pre-deployment')
                : router.push({ pathname: '/(student)/documents/upload', params: { type: item.document_type } })}>
                <Text style={{ color: colors.accent }}>{item.document_type === 'acceptance_letter' ? 'Open Acceptance Letter' : 'Go to upload'}</Text>
              </TouchableOpacity>}
            </View>)}
          </View>}
          <TouchableOpacity accessibilityRole="button" onPress={() => guest ? guest.applications() : router.push('/(student)/applications')} style={{ padding: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
            <Text style={{ color: colors.textPrimary, fontWeight: '700' }}>Placement and acceptance letters</Text>
            <Text style={{ color: colors.textSecondary, marginTop: 4 }}>View your signed placement letter or check the Acceptance Letter.</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" onPress={() => guest ? guest.completion() : router.push('/(student)/completion')} style={{ padding: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
            <Text style={{ color: colors.textPrimary, fontWeight: '700' }}>Certificate of Completion</Text>
            <Text style={{ color: colors.textSecondary, marginTop: 4 }}>View the certificate provided by your company.</Text>
          </TouchableOpacity>
        </View>}
        renderItem={renderDocument}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.accent}
          />
        }
        onScroll={handleScroll}
        scrollEventThrottle={16}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Ionicons
              name="document-text-outline"
              size={64}
              color={colors.border}
            />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {selectedFilter === "hidden" ? "No hidden documents"
                : selectedFilter === "all" ? "No visible documents"
                : `No ${FILTERS.find((filter) => filter.value === selectedFilter)?.label.toLowerCase()} documents`}
            </Text>
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              {selectedFilter === "hidden" ? "Documents you hide appear here. Use their options to restore them."
                : selectedFilter === "all" && documents.length > 0 ? "Check the Hidden filter to restore your documents."
                : selectedFilter === "all" ? "Upload your internship documents to get started"
                : "Try a different filter or upload a new document"}
            </Text>
            {selectedFilter === "all" && (
              <TouchableOpacity
                style={[styles.emptyButton,
                  { backgroundColor: colors.primary }, isDark && { backgroundColor: false ? colors.surfaceTertiary : colors.accent }]}
                onPress={() => guest ? guest.explain('Upload document') : router.push("/(student)/documents/upload")}
              >
                <Text style={[styles.emptyButtonText, isDark && { color: (false ? colors.textSecondary : colors.onAccent) }]}>Upload Now</Text>
              </TouchableOpacity>
            )}
          </View>
        }
        ListFooterComponent={<View style={styles.listFooter} />}
      />

      <Modal
        visible={actionDocument !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setActionDocument(null)}
      >
        <View style={styles.menuOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel="Close document options"
            onPress={() => setActionDocument(null)}
          />
          <View
            accessibilityViewIsModal
            style={[styles.menuSheet, { backgroundColor: colors.card, borderColor: colors.border, paddingBottom: Math.max(insets.bottom, 16) }]}
          >
            <ScrollView bounces={false}>
              <View style={[styles.menuHeader, { borderBottomColor: colors.border }]}>
                <View style={{ flex: 1 }}>
                  <Text accessibilityRole="header" style={[styles.menuTitle, { color: colors.textPrimary }]}>Document options</Text>
                  <Text numberOfLines={2} style={[styles.menuFilename, { color: colors.textSecondary }]}>
                    {actionDocument?.original_filename || (actionDocument && documentTypeName(actionDocument.type))}
                  </Text>
                  {retainedVersion && <Text style={[styles.menuFilename, { color: colors.textSecondary }]}>This version is retained for review history.</Text>}
                </View>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close document options" style={styles.optionsButton} onPress={() => setActionDocument(null)}>
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                accessibilityRole="button"
                style={styles.menuOption}
                onPress={() => {
                  const document = actionDocument;
                  setActionDocument(null);
                  if (document) router.push(`/(student)/documents/${document.id}` as any);
                }}
              >
                <Ionicons name="information-circle-outline" size={22} color={colors.accent} />
                <Text style={[styles.menuOptionText, { color: colors.textPrimary }]}>View details</Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                style={styles.menuOption}
                onPress={() => {
                  const document = actionDocument;
                  setActionDocument(null);
                  if (document) void handlePreview(document);
                }}
              >
                <Ionicons name="eye-outline" size={22} color={colors.accent} />
                <Text style={[styles.menuOptionText, { color: colors.textPrimary }]}>View document</Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                disabled={!hiddenStorageKey || savingVisibility}
                accessibilityState={{ disabled: !hiddenStorageKey || savingVisibility }}
                style={[styles.menuOption, { opacity: !hiddenStorageKey || savingVisibility ? 0.45 : 1 }]}
                onPress={() => { if (actionDocument) confirmVisibility(actionDocument); }}
              >
                <Ionicons name={actionDocument && hiddenIds.includes(actionDocument.id) ? "refresh-outline" : "eye-off-outline"} size={22} color={colors.accent} />
                <Text style={[styles.menuOptionText, { color: colors.textPrimary }]}>
                  {savingVisibility ? "Saving…" : actionDocument && hiddenIds.includes(actionDocument.id) ? "Restore to list" : "Hide from my list"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ disabled: retainedVersion }}
                disabled={retainedVersion}
                style={[styles.menuOption, { borderTopWidth: 1, borderTopColor: colors.border, opacity: retainedVersion ? 0.45 : 1 }]}
                onPress={() => {
                  const document = actionDocument;
                  setActionDocument(null);
                  if (document) confirmDelete(document);
                }}
              >
                <Ionicons name="trash-outline" size={22} color={colors.error} />
                <Text style={[styles.menuOptionText, { color: colors.error }]}>Delete document</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 0,
    paddingBottom: 12,
  },
  headerTitle: { fontSize: 20, fontWeight: "700" },
  uploadButton: { padding: 4 },

  filtersWrapper: {
    paddingBottom: 12,
  },
  filtersContainer: {
    paddingHorizontal: 20,
    gap: 8,
  },
  filterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  filterChipText: {
    fontSize: 13,
    fontWeight: "500",
  },
  filterCountBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    justifyContent: "center",
    alignItems: "center",
  },
  filterCountText: {
    fontSize: 11,
    fontWeight: "700",
  },

  listContent: {
    paddingHorizontal: 20,
    paddingBottom: 10,
    flexGrow: 1,
  },
  listFooter: { height: 80 },
  documentCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  documentIcon: {
    width: 48,
    height: 48,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  documentInfo: { flex: 1 },
  documentType: { fontSize: 15, fontWeight: "600" },
  documentDescription: { fontSize: 13, marginTop: 2 },
  documentDate: { fontSize: 11, marginTop: 2, opacity: 0.7 },
  documentActions: { alignItems: "flex-end", gap: 4 },
  optionsButton: {
    width: 44,
    height: 44,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  menuOverlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  menuSheet: {
    width: "100%",
    maxWidth: 560,
    maxHeight: "80%",
    alignSelf: "center",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  menuHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  menuTitle: { fontSize: 17, fontWeight: "700" },
  menuFilename: { fontSize: 12, lineHeight: 18, marginTop: 4 },
  menuOption: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingVertical: 14 },
  menuOptionText: { flex: 1, fontSize: 15, fontWeight: "500" },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  statusIcon: { marginRight: 4 },
  statusText: { fontSize: 11, fontWeight: "600" },
  confidenceBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    gap: 2,
  },
  confidenceText: { fontSize: 9, fontWeight: "600" },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 60,
  },
  emptyTitle: { fontSize: 18, fontWeight: "600", marginTop: 16 },
  emptyText: {
    fontSize: 14,
    marginTop: 8,
    textAlign: "center",
    paddingHorizontal: 40,
  },
  emptyButton: {
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 20,
  },
  emptyButtonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },
});
