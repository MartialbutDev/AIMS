// app/(student)/journals/[id].tsx
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams, useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { openPrivateFile } from "../../../src/services/privateFile.service";
import { useTheme } from "../../../src/context/ThemeContext";
import { journalService, Journal } from "../../../src/services/journal.service";
import { ActionResultContent, type ActionResult } from "../../../src/components/ActionResultModal";
import { FormSheet } from "../../../src/components/FormSheet";
import { ActionButton } from "../../../src/components/account/AccountUI";
import { submissionErrorMessage } from "../../../src/services/submissionRecovery";
import { journalResult } from "../../../src/utils/studentSubmissionResults";

const statusColors: Record<string, string> = {
  draft: "#6B7280",
  submitted: "#3B82F6",
  reviewing: "#8B5CF6",
  approved: "#10B981",
  rejected: "#EF4444",
};

const statusLabels: Record<string, string> = {
  draft: "Draft",
  submitted: "Submitted",
  reviewing: "Reviewing",
  approved: "Approved",
  rejected: "Rejected",
};

export default function JournalDetailScreen() {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [loading, setLoading] = useState(true);
  const [journal, setJournal] = useState<Journal | null>(null);
  const [opening, setOpening] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [editorMessage, setEditorMessage] = useState('');
  const [editorError, setEditorError] = useState('');
  const saving = useRef(false);

  const load = useCallback(
    async (showSpinner = true) => {
      if (!id) return;
      try {
        if (showSpinner) setLoading(true);
        const data = await journalService.getJournalById(id);
        setJournal(data);
      } catch (error) {
        console.error("Error fetching journal detail:", error);
        Alert.alert("Error", "Failed to load journal");
      } finally {
        if (showSpinner) setLoading(false);
      }
    },
    [id]
  );

  useFocusEffect(
    useCallback(() => {
      load(!journal);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id])
  );

  const handleOpenPDF = async () => {
    if (!journal || opening) return;
    setOpening(true);
    try {
      await openPrivateFile(`/journals/${encodeURIComponent(journal.id)}/file`, "journal");
    } catch (error) {
      Alert.alert("Couldn’t open PDF", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setOpening(false);
    }
  };

  function openEditor() {
    if (!journal || journal.status !== 'draft') return;
    setTitle(journal.title);
    setSummary(journal.summary ?? '');
    setEditorMessage('');
    setEditorError('');
    setEditing(true);
  }

  function closeResult() {
    setResult(null);
    if (journal?.status !== 'draft') setEditing(false);
  }

  async function saveDraft(submit: boolean) {
    if (!journal || journal.status !== 'draft' || saving.current || title.trim().length < 2) return;
    saving.current = true;
    setSubmitting(true);
    setEditorError('');
    setEditorMessage('');
    try {
      const saved = await journalService.updateJournal(journal.id, {
        title: title.trim(), summary: summary.trim(), ...(submit ? { status: 'submitted' } : {}),
      });
      setJournal(saved);
      if (submit) setResult(journalResult(saved.week));
      else setEditorMessage('Draft saved.');
    } catch (error) {
      setEditorError(submissionErrorMessage(error, 'Could not save the journal. Please try again.'));
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  }

  const handleDelete = () => {
    if (!journal) return;
    Alert.alert("Delete Journal", "Delete this journal? This cannot be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          try {
            await journalService.deleteJournal(journal.id);
            Alert.alert("Success", "Journal deleted");
            router.back();
          } catch (error: any) {
            Alert.alert(
              "Error",
              error.response?.data?.detail || "Failed to delete journal"
            );
          }
        },
      },
    ]);
  };

  const handleReplaceFile = async () => {
    if (!journal || journal.status !== 'draft' || saving.current) return;
    saving.current = true;
    setSubmitting(true);
    setEditorError('');
    setEditorMessage('');
    try {
      const DocumentPicker = await import("expo-document-picker");
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf", "image/jpeg", "image/png"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const asset = result.assets?.[0];
      if (!asset) return;

      if (!/\.(pdf|jpe?g|png)$/i.test(asset.name)) {
        setEditorError('Choose a PDF, JPG or PNG.');
        return;
      }

      const saved = await journalService.replaceFile(
        journal.id,
        asset.uri,
        asset.name,
        asset.mimeType
      );
      setJournal(saved);
      setResult(journalResult(saved.week, true));
    } catch (error) {
      setEditorError(submissionErrorMessage(error, 'Could not replace the file. Please try again.'));
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  const formatDate = (dateString: string) => {
    const d = new Date(dateString);
    return d.toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={styles.centerContent}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
            Loading journal...
          </Text>
        </View>
      </View>
    );
  }

  if (!journal) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={styles.centerContent}>
          <Ionicons name="book-outline" size={64} color={colors.border} />
          <Text style={[styles.errorText, { color: colors.textSecondary }]}>
            Journal not found
          </Text>
          <TouchableOpacity
            style={[styles.retryButton, { backgroundColor: colors.primary }, isDark && { backgroundColor: false ? colors.surfaceTertiary : colors.accent }]}
            onPress={() => load(true)}
          >
            <Text style={[styles.retryButtonText, isDark && { color: (false ? colors.textSecondary : colors.onAccent) }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const isEditable = journal.status === "draft";
  const statusColor = statusColors[journal.status] || "#6B7280";

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar
        style={isDark ? "light" : "dark"}
        backgroundColor={colors.background}
      />

      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
        >
          <Ionicons
            name="arrow-back-outline"
            size={24}
            color={colors.textPrimary}
          />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
          Journal Details
        </Text>
        <View style={styles.headerRight} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: 30 + insets.bottom },
        ]}
      >
        {/* Header card */}
        <View style={[styles.headerCard, { backgroundColor: colors.card }]}>
          <View style={styles.headerRow}>
            <View
              style={[
                styles.weekBadge,
                { backgroundColor: `${colors.primary}10` },
              ]}
            >
              <Text style={[styles.weekBadgeText, { color: colors.accent }]}>
                Week {journal.week}
              </Text>
            </View>
            <View
              style={[
                styles.statusBadge,
                { backgroundColor: `${statusColor}15` },
              ]}
            >
              <Text style={[styles.statusText, { color: statusColor }]}>
                {statusLabels[journal.status] || journal.status}
              </Text>
            </View>
          </View>
          <Text style={[styles.journalTitle, { color: colors.textPrimary }]}>
            {journal.title}
          </Text>
          <View style={styles.dateRow}>
            <Ionicons
              name="calendar-outline"
              size={16}
              color={colors.textSecondary}
            />
            <Text style={[styles.dateText, { color: colors.textSecondary }]}>
              {formatDate(journal.created_at)}
            </Text>
          </View>
        </View>

        {/* Summary */}
        {journal.summary && (
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
              Summary
            </Text>
            <Text
              style={[
                styles.summaryText,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  color: colors.textSecondary,
                },
              ]}
            >
              {journal.summary}
            </Text>
          </View>
        )}

        {/* PDF file section */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
            Journal File
          </Text>
          <View
            style={[
              styles.fileCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View
              style={[
                styles.fileIconContainer,
                { backgroundColor: `${colors.primary}15` },
              ]}
            >
              <Ionicons
                name="document-text-outline"
                size={36}
                color={colors.accent}
              />
            </View>
            <Text style={[styles.fileLabel, { color: colors.textSecondary }]}>
              PDF Document
            </Text>
            <TouchableOpacity
              style={[styles.openPdfButton, { backgroundColor: colors.primary }, isDark && { backgroundColor: Boolean(opening) ? colors.surfaceTertiary : colors.accent }]}
              onPress={handleOpenPDF}
              disabled={opening}
              activeOpacity={0.85}
            >
              <Ionicons name="open-outline" size={20} color={isDark ? (Boolean(opening) ? colors.textSecondary : colors.onAccent) : "#FFFFFF"} />
              <Text style={[styles.openPdfButtonText, isDark && { color: (Boolean(opening) ? colors.textSecondary : colors.onAccent) }]}>{opening ? "Opening…" : "Open PDF"}</Text>
            </TouchableOpacity>
          </View>

        </View>

        {/* Feedback */}
        {journal.feedback && (
          <View style={styles.section}>
            <View style={styles.feedbackHeader}>
              <Ionicons
                name="chatbubble-ellipses-outline"
                size={20}
                color={colors.accent}
              />
              <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                Feedback
              </Text>
            </View>
            <View
              style={[
                styles.feedbackCard,
                {
                  backgroundColor: `${colors.primary}05`,
                  borderColor: `${colors.primary}20`,
                },
              ]}
            >
              <Text style={[styles.feedbackText, { color: colors.textPrimary }]}>
                {journal.feedback}
              </Text>
            </View>
          </View>
        )}

        {/* Metadata */}
        <View
          style={[
            styles.metadataCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={styles.metadataItem}>
            <Text style={[styles.metadataLabel, { color: colors.textSecondary }]}>
              Created
            </Text>
            <Text style={[styles.metadataValue, { color: colors.textPrimary }]}>
              {formatDate(journal.created_at)}
            </Text>
          </View>
          <View
            style={[styles.metadataDivider, { backgroundColor: colors.border }]}
          />
          <View style={styles.metadataItem}>
            <Text style={[styles.metadataLabel, { color: colors.textSecondary }]}>
              Status
            </Text>
            <Text style={[styles.metadataValue, { color: colors.textPrimary }]}>
              {statusLabels[journal.status] || journal.status}
            </Text>
          </View>
        </View>

        {/* Actions for drafts */}
        {isEditable && (
          <>
            <ActionButton title="Edit draft" onPress={openEditor} disabled={submitting} />

            <TouchableOpacity
              style={styles.deleteButton}
              onPress={handleDelete}
            >
              <Ionicons name="trash-outline" size={20} color="#EF4444" />
              <Text style={styles.deleteButtonText}>Delete Journal</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
      {editing && <FormSheet title={result ? 'Journal update' : `Edit week ${journal.week} draft`} busy={submitting}
        close={result ? closeResult : () => setEditing(false)}>
        {result ? <ActionResultContent result={result} close={closeResult} embedded /> : <>
          {!!editorError && <Text accessibilityLiveRegion="polite" style={{ color: colors.error }}>{editorError}</Text>}
          {!!editorMessage && <Text accessibilityLiveRegion="polite" style={{ color: colors.textPrimary }}>{editorMessage}</Text>}
          <Text style={{ color: colors.textPrimary }}>Title</Text>
          <TextInput accessibilityLabel="Journal title" value={title} onChangeText={setTitle} maxLength={255} editable={!submitting}
            style={[styles.editorInput, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.card }]} />
          <Text style={{ color: colors.textPrimary }}>Summary</Text>
          <TextInput accessibilityLabel="Journal summary" value={summary} onChangeText={setSummary} maxLength={500} editable={!submitting} multiline
            style={[styles.editorInput, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.card }]} />
          <ActionButton title="Replace file" onPress={() => void handleReplaceFile()} disabled={submitting} secondary />
          <ActionButton title="Save draft" onPress={() => void saveDraft(false)} disabled={submitting || title.trim().length < 2} secondary />
          <ActionButton title="Submit for review" onPress={() => void saveDraft(true)} disabled={submitting || title.trim().length < 2} />
        </>}
      </FormSheet>}
    </View>
  );
}

const styles = StyleSheet.create({
  editorInput: { minHeight: 46, padding: 12, borderWidth: 1, borderRadius: 10 },
  container: { flex: 1 },
  centerContent: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: { marginTop: 12, fontSize: 14 },
  errorText: { marginTop: 12, fontSize: 16 },
  retryButton: {
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 16,
  },
  retryButtonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 0,
    paddingBottom: 12,
  },
  backButton: { padding: 4 },
  headerTitle: { fontSize: 20, fontWeight: "700" },
  headerRight: { width: 32 },
  content: { paddingHorizontal: 20 },
  headerCard: {
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  weekBadge: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 8,
  },
  weekBadgeText: { fontSize: 12, fontWeight: "600" },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  statusText: { fontSize: 11, fontWeight: "600" },
  journalTitle: { fontSize: 20, fontWeight: "700", marginBottom: 6 },
  dateRow: { flexDirection: "row", alignItems: "center" },
  dateText: { fontSize: 13, marginLeft: 6 },
  section: { marginBottom: 16 },
  sectionTitle: { fontSize: 16, fontWeight: "600", marginBottom: 8 },

  // PDF file card
  fileCard: {
    padding: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
  },
  fileIconContainer: {
    width: 72,
    height: 72,
    borderRadius: 36,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 12,
  },
  fileLabel: { fontSize: 13, marginBottom: 16 },
  openPdfButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 28,
    borderRadius: 12,
  },
  openPdfButtonText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
  },

  // Summary
  summaryText: {
    fontSize: 14,
    lineHeight: 22,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
  },

  // Feedback
  feedbackHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  feedbackCard: { padding: 14, borderRadius: 12, borderWidth: 1 },
  feedbackText: { fontSize: 14, lineHeight: 22 },

  // Metadata
  metadataCard: {
    flexDirection: "row",
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
    borderWidth: 1,
  },
  metadataItem: { flex: 1 },
  metadataDivider: { width: 1, height: 40, marginHorizontal: 12 },
  metadataLabel: { fontSize: 11, marginBottom: 2 },
  metadataValue: { fontSize: 12 },

  deleteButton: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 14,
    marginTop: 4,
  },
  deleteButtonText: {
    fontSize: 14,
    color: "#EF4444",
    fontWeight: "500",
    marginLeft: 8,
  },
});