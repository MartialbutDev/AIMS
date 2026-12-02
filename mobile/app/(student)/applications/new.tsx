// app/(student)/applications/new.tsx
import { useIsFocused } from "@react-navigation/native";
import { StudentCompanyCard, studentCompanyGrid } from '../../../src/components/StudentCompanyCard'
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState, useCallback, useEffect, useRef } from "react";
import { ActionResultContent, type ActionResult } from "../../../src/components/ActionResultModal";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Modal,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StudentCompanyRequests } from "../../../src/components/StudentCompanyRequests";
import { useTheme } from "../../../src/context/ThemeContext";
import api from "../../../src/services/api";

interface Company {
  id: string;
  name: string;
  description: string;
  industry: string;
  is_moa_signed: boolean;
  intake?: { capacity: number | null; accepted: number; remaining: number | null; status: string; can_apply: boolean };
}

interface Document {
  id: string;
  type: string;
  description: string;
  original_filename?: string;
  verification_status: string;
  is_current_approved?: boolean;
  file_path?: string;
  created_at: string;
}

type AttachmentType = "resume" | "application_letter";

function isApprovedAttachment(doc: Document, type: AttachmentType) {
  return doc.type === type && doc.is_current_approved && doc.verification_status === "verified";
}

const intakeLabel = (intake?: Company['intake']) => ({
  accepting: 'Accepting interns', closed: 'Not accepting interns', full: 'Capacity reached',
  moa_expired: 'Applications paused — MOA renewal required',
  moa_unavailable: 'Applications paused — valid MOA required',
  not_configured: 'Capacity not set', unavailable: 'Availability unavailable',
} as Record<string, string>)[intake?.status || 'unavailable'] || 'Availability unavailable';

const intakeText = ({ intake }: Company) =>
  intakeLabel(intake) + (intake?.capacity != null ? ` · ${intake.remaining} of ${intake.capacity} slots available` : '');

// Normalize the many shape variations we might get from the backend
const normalizeDoc = (raw: any): Document => ({
  id: String(raw.id ?? ""),
  type: String(raw.type ?? "document").toLowerCase(),
  description: String(raw.description ?? ""),
  original_filename: raw.original_filename,
  verification_status: String(raw.verification_status ?? "pending").toLowerCase(),
  is_current_approved: raw.is_current_approved === true,
  file_path: raw.file_path,
  created_at: raw.created_at ?? new Date().toISOString(),
});

const toArray = <T,>(payload: any): T[] => {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && Array.isArray(payload.items)) return payload.items as T[];
  return [];
};

export default function NewApplicationScreen() {
  const { colors, isDark } = useTheme();
  const { companyRequests, requestId } = useLocalSearchParams<{ companyRequests?: string; requestId?: string }>();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();

  const [loading, setLoading] = useState(false);
  const [companyOpen, setCompanyOpen] = useState(false);
  const [submissionResult, setSubmissionResult] = useState<ActionResult | null>(null);
  const [reviewVisible, setReviewVisible] = useState(false);
  const [expandedDocument, setExpandedDocument] = useState<AttachmentType | null>(null);
  const submissionGuard = useRef(false);
  const openingUpload = useRef(false);
  const documentRequest = useRef(0);
  const [eligibility, setEligibility] = useState<{ allowed: boolean; reason: string | null } | null>(null);
  const [checkingEligibility, setCheckingEligibility] = useState(true);
  const [eligibilityRevision, setEligibilityRevision] = useState(0);

  useEffect(() => {
    if (!isFocused) return;
    let active = true;
    setCheckingEligibility(true);
    api.get('/applications/eligibility')
      .then(response => { if (active) setEligibility(response.data); })
      .catch(() => { if (active) setEligibility({ allowed: false, reason: 'Could not check application eligibility. Please retry.' }); })
      .finally(() => { if (active) setCheckingEligibility(false); });
    return () => { active = false; };
  }, [isFocused, eligibilityRevision]);

  const [companies, setCompanies] = useState<Company[]>([]);
  const [loadingCompanies, setLoadingCompanies] = useState(true);
  const [selectedCompany, setSelectedCompany] = useState<string>("");
  const [position, setPosition] = useState("");

  const [documents, setDocuments] = useState<Document[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [selectedResume, setSelectedResume] = useState<Document | null>(null);
  const [selectedLetter, setSelectedLetter] = useState<Document | null>(null);
  const [documentsUnavailable, setDocumentsUnavailable] = useState(false);

  // -------- fetch --------

  const fetchCompanies = useCallback(async () => {
    try {
      const response = await api.get("/companies/");
      setCompanies(toArray<Company>(response.data));
    } catch (error) {
      console.error("Error fetching companies:", error);
      Alert.alert("Error", "Failed to load companies");
    } finally {
      setLoadingCompanies(false);
    }
  }, []);

  const fetchDocuments = useCallback(async () => {
    const request = ++documentRequest.current;
    try {
      setLoadingDocs(true);
      setDocumentsUnavailable(false);
      const response = await api.get("/documents/?current_term_only=true");
      if (request !== documentRequest.current) return;
      const normalized = toArray<any>(response.data).map(normalizeDoc);
      setDocuments(normalized);
      setSelectedResume(current => normalized.find(doc => doc.id === current?.id && isApprovedAttachment(doc, "resume")) ?? null);
      setSelectedLetter(current => normalized.find(doc => doc.id === current?.id && isApprovedAttachment(doc, "application_letter")) ?? null);
    } catch {
      if (request === documentRequest.current) setDocumentsUnavailable(true);
    } finally {
      if (request === documentRequest.current) setLoadingDocs(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    openingUpload.current = false;
    void fetchCompanies();
    void fetchDocuments();
    return () => { documentRequest.current += 1; };
  }, [fetchCompanies, fetchDocuments]));

  function openCompany(companyId: string) {
    if (companyId !== selectedCompany) {
      setPosition("");
      setSelectedLetter(null);
    }
    setSelectedCompany(companyId);
    setReviewVisible(false);
    setExpandedDocument(null);
    setCompanyOpen(true);
  }

  async function openRequestedCompany(companyId: string) {
    const { data: company } = await api.get<Company>('/companies/' + encodeURIComponent(companyId));
    setCompanies(previous => previous.some(item => item.id === company.id)
      ? previous.map(item => item.id === company.id ? company : item) : [...previous, company]);
    openCompany(companyId);
  }

  function closeCompany() {
    if (submissionGuard.current) return;
    if (reviewVisible) {
      setReviewVisible(false);
      return;
    }
    if (expandedDocument) {
      setExpandedDocument(null);
      return;
    }
    setCompanyOpen(false);
  }

  function openAttachmentUpload(type: AttachmentType) {
    if (openingUpload.current) return;
    openingUpload.current = true;
    Keyboard.dismiss();
    setExpandedDocument(null);
    router.push({ pathname: "/(student)/documents/upload", params: { type, returnTo: "application-draft" } });
  }

  function renderDocumentPicker(type: AttachmentType) {
    const isResume = type === "resume";
    const label = isResume ? "Résumé / CV" : "Application Letter";
    const selected = isResume ? selectedResume : selectedLetter;
    const setSelected = isResume ? setSelectedResume : setSelectedLetter;
    const approved = documents.filter(doc => isApprovedAttachment(doc, type));
    const pending = documents.some(doc => doc.type === type && doc.verification_status === "pending");
    const rejected = documents.some(doc => doc.type === type && doc.verification_status === "rejected");
    const expanded = expandedDocument === type;
    const status = selected ? "Attached" : approved.length ? "Approved file available" : pending ? "Pending review" : rejected ? "Rejected" : "No approved file";
    const attachment = selected ?? (approved.length === 1 ? approved[0] : null);
    const statusIcon = selected ? "checkmark-circle-outline" : approved.length ? "document-text-outline"
      : pending ? "time-outline" : rejected ? "alert-circle-outline" : "cloud-upload-outline";
    const chooseFile = (doc: Document) => { setSelected(doc); setExpandedDocument(null); };

    return <View style={[styles.attachmentCard, { borderColor: selected ? colors.accent : colors.border, backgroundColor: colors.surfaceSecondary }]}>
      <View style={styles.attachmentHeader}>
        <View style={[styles.attachmentIcon, { backgroundColor: colors.accentMuted }]}>
          <Ionicons name={statusIcon} size={20} color={colors.accent} />
        </View>
        <View style={[styles.flexText, styles.documentField]}>
          <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>{label}</Text>
          <Text style={{ color: colors.textSecondary }}>{isResume ? "Required" : "Optional"}</Text>
        </View>
      </View>
      <Text accessibilityLiveRegion="polite" style={[styles.attachmentStatus, { color: selected ? colors.accent : colors.textPrimary }]}>{status}</Text>
      {attachment && <Text style={{ color: colors.textSecondary }}>{attachment.original_filename || attachment.description || label}</Text>}
      {approved.length === 1 && !selected && <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Use this file for ${label}`}
        onPress={() => chooseFile(approved[0])} style={[styles.attachmentButton, { backgroundColor: colors.accentMuted }]}>
        <Ionicons name="checkmark-outline" size={18} color={colors.accent} />
        <Text style={[styles.attachmentButtonText, { color: colors.accent }]}>Use this file</Text>
      </TouchableOpacity>}
      {approved.length > 1 && <>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`Select approved ${label}`}
          onPress={() => setExpandedDocument(expanded ? null : type)}
          style={[styles.attachmentButton, { backgroundColor: colors.accentMuted }]}
        >
          <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.accent} />
          <Text style={[styles.attachmentButtonText, { color: colors.accent }]}>{selected ? "Change file" : "Choose an approved file"}</Text>
        </TouchableOpacity>
        {expanded && <View style={styles.options}>
          {approved.map(doc => <TouchableOpacity
            key={doc.id}
            accessibilityRole="button"
            accessibilityState={{ selected: doc.id === selected?.id }}
            onPress={() => chooseFile(doc)}
            style={[styles.picker, { borderColor: colors.border }]}
          >
            <Text style={[styles.flexText, { color: colors.textPrimary }]}>{doc.original_filename || doc.description || label}</Text>
            {doc.id === selected?.id && <Ionicons name="checkmark" size={18} color={colors.accent} />}
          </TouchableOpacity>)}
        </View>}
      </>}
      {!isResume && selected && <TouchableOpacity accessibilityRole="button" onPress={() => { setSelected(null); setExpandedDocument(null); }} style={styles.textButton}>
        <Text style={{ color: colors.accent }}>Remove attachment</Text>
      </TouchableOpacity>}
      {!approved.length && <>
        {(pending || rejected) && <Text style={{ color: colors.textSecondary }}>{pending ? "You can use this file once it’s approved." : "Upload a corrected copy for review."}</Text>}
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Upload ${label}`}
          onPress={() => openAttachmentUpload(type)} style={[styles.attachmentButton, { backgroundColor: colors.accentMuted }]}>
          <Ionicons name="cloud-upload-outline" size={18} color={colors.accent} />
          <Text style={[styles.attachmentButtonText, { color: colors.accent }]}>{pending || rejected ? "Upload another file" : isResume ? "Upload résumé" : "Upload application letter"}</Text>
        </TouchableOpacity>
      </>}
    </View>;
  }

  // -------- submit --------

  const handleSubmit = async () => {
    if (submissionGuard.current) return;
    if (checkingEligibility || !eligibility?.allowed) {
      return Alert.alert('Application unavailable', eligibility?.reason || 'Checking application eligibility.');
    }
    if (!selectedCompany) return Alert.alert("Error", "Please select a company");
    const intake = companies.find(company => company.id === selectedCompany)?.intake;
    if (!intake?.can_apply) return Alert.alert('Applications unavailable', intakeLabel(intake));
    if (position.trim().length < 2) return Alert.alert("Error", "Please enter a position");
    if (loadingDocs || documentsUnavailable) return;
    if (!selectedResume)
      return Alert.alert("Error", "Please select a verified Resume/CV");

    submissionGuard.current = true;
    setLoading(true);
    try {
      const response = await api.post("/applications/", {
        company_id: selectedCompany,
        position: position.trim(),
        resume_id: selectedResume.id,
        application_letter_id: selectedLetter?.id ?? null,
      });

      setCompanyOpen(false);
      setReviewVisible(false);
      setSubmissionResult({ title: 'Application submitted', detail: companies.find(company => company.id === selectedCompany)?.name,
        nextStep: 'Your coordinator will prepare the Letter of Intent.', action: { label: 'View application', onPress: () => {
          router.replace({ pathname: '/(student)/applications/[id]', params: { id: response.data.id } });
        } }, secondary: [{ label: 'View all applications', onPress: () => router.replace('/(student)/applications') }],
      });

      setSelectedCompany("");
      setPosition("");
      setSelectedResume(null);
      setSelectedLetter(null);
    } catch (error: any) {
      if (!error.response || [408, 500, 502, 504].includes(error.response.status)) {
        Alert.alert("Submission unconfirmed", "Check Applications before submitting again.", [{ text: "Keep editing", style: "cancel" }, { text: "View applications", onPress: () => router.push("/(student)/applications") }]);
        return;
      }
      if (error.response?.status === 409) { setEligibilityRevision(value => value + 1); void fetchCompanies(); }
      const detail = error.response?.data?.detail;
      setSubmissionResult({ title: 'Application could not be submitted', status: 'rejected',
        detail: typeof detail === 'string' ? detail : 'Check your application details and try again.' });
    } finally {
      submissionGuard.current = false;
      setLoading(false);
    }
  };

  const selectedCompanyData = companies.find((c) => c.id === selectedCompany);
  const canSubmit =
    eligibility?.allowed === true &&
    !checkingEligibility &&
    !!selectedCompany &&
    selectedCompanyData?.intake?.can_apply === true &&
    position.trim().length >= 2 &&
    !!selectedResume &&
    !loadingDocs &&
    !documentsUnavailable &&
    !loading;

  const disabledReason = checkingEligibility ? "Checking eligibility…" : !eligibility?.allowed ? eligibility?.reason || "Contact your coordinator for help."
    : !selectedCompanyData?.intake?.can_apply ? intakeLabel(selectedCompanyData?.intake)
    : loadingDocs ? "Checking your documents…" : documentsUnavailable ? "Retry loading your documents before applying."
    : !selectedResume ? "Select your current approved résumé." : position.trim().length < 2 ? "Enter your internship position." : "";
  const reviewRows = [
    ["Position", position],
    ["Résumé / CV", selectedResume?.original_filename || selectedResume?.description || "Approved résumé"],
    ["Application Letter", selectedLetter ? selectedLetter.original_filename || selectedLetter.description || "Approved application letter" : "Not attached"],
  ];

  // -------- render --------

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar
        style={isDark ? "light" : "dark"}
        backgroundColor={colors.background}
      />

      <FindCompanyHeader onBack={() => router.back()} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 20) }]}
      >
        <StudentCompanyRequests key={requestId || companyRequests || 'find-company'} onApply={openRequestedCompany}
          initiallyOpen={!!companyRequests || !!requestId} requestId={requestId} />
        {checkingEligibility ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={{ color: colors.textSecondary }}>Checking application eligibility…</Text>
          </View>
        ) : !eligibility?.allowed ? (
          <View style={styles.emptyContainer}>
            <Ionicons name="information-circle-outline" size={40} color={colors.accent} />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>Application unavailable</Text>
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>{eligibility?.reason}</Text>
            <TouchableOpacity accessibilityRole="button" onPress={() => setEligibilityRevision(value => value + 1)} style={{ minHeight: 48, padding: 14 }}>
              <Text style={{ color: colors.accent }}>Check again</Text>
            </TouchableOpacity>
          </View>
        ) : loadingCompanies ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
              Loading companies...
            </Text>
          </View>
        ) : companies.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Ionicons name="business-outline" size={64} color={colors.border} />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              No Companies Available
            </Text>
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              There are no companies accepting applications at the moment.
            </Text>
          </View>
        ) : (
          <View>
            <Text style={[styles.sectionLabel, { color: colors.textPrimary }]}>Choose a company</Text>
            <View style={studentCompanyGrid}>
              {companies.map(company => (
                <StudentCompanyCard key={company.id} name={company.name} industry={company.industry}
                  availability={intakeText(company)} onOpen={() => openCompany(company.id)} />
              ))}
            </View>
          </View>
        )}
      </ScrollView>

      <Modal visible={isFocused && (companyOpen || !!submissionResult)} transparent animationType="fade"
        onRequestClose={submissionResult ? () => setSubmissionResult(null) : closeCompany}>
        {submissionResult ? <ActionResultContent result={submissionResult} close={() => setSubmissionResult(null)} /> : <KeyboardAvoidingView style={[styles.modalOverlay, { paddingTop: Math.max(16, insets.top), paddingBottom: Math.max(16, insets.bottom) }]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View accessibilityViewIsModal style={[styles.modalPanel, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[styles.modalHeader, { borderColor: colors.border }]}>
              <View style={styles.flexText}>
                <Text accessibilityRole="header" style={[styles.modalTitle, { color: colors.textPrimary }]}>{selectedCompanyData?.name || "Company unavailable"}</Text>
                <Text style={{ color: colors.textSecondary }}>{reviewVisible ? "Review application" : selectedCompanyData && intakeText(selectedCompanyData)}</Text>
              </View>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close application" disabled={loading}
                onPress={() => setCompanyOpen(false)} style={styles.closeButton}>
                <Ionicons name="close-outline" size={26} color={colors.textPrimary} />
              </TouchableOpacity>
            </View>
            <ScrollView key={reviewVisible ? "review" : "form"} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.modalContent}>
              {reviewVisible ? <>
                {reviewRows.map(([label, value]) => <View key={label} style={styles.documentField}>
                  <Text style={{ color: colors.textSecondary }}>{label}</Text>
                  <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>{value}</Text>
                </View>)}
                <Text style={{ color: colors.textSecondary }}>These files stay attached to this application.</Text>
              </> : <>
                {!!selectedCompanyData?.description && <Text style={{ color: colors.textSecondary }}>{selectedCompanyData.description}</Text>}
                {selectedCompanyData?.intake?.can_apply && <>
                  <View style={styles.documentField}>
                    <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>Internship position *</Text>
                    <TextInput accessibilityLabel="Internship position" style={[styles.input, { color: colors.textPrimary, borderColor: colors.border }]}
                      placeholder="e.g., Software Engineering Intern" placeholderTextColor={colors.textSecondary}
                      maxLength={255} value={position} onChangeText={setPosition} />
                  </View>
                  <Text accessibilityRole="header" style={[styles.fieldLabel, { color: colors.textPrimary }]}>Application documents</Text>
                  {loadingDocs ? <ActivityIndicator accessibilityLabel="Loading documents" color={colors.accent} /> : documentsUnavailable ?
                    <TouchableOpacity accessibilityRole="button" onPress={() => void fetchDocuments()} style={styles.textButton}>
                      <Text style={{ color: colors.accent }}>Retry loading documents</Text>
                    </TouchableOpacity> : <>
                      {renderDocumentPicker("resume")}
                      {renderDocumentPicker("application_letter")}
                    </>}
                </>}
              </>}
            </ScrollView>
            {(selectedCompanyData?.intake?.can_apply || reviewVisible) && <View style={[styles.modalFooter, { borderColor: colors.border }]}>
              {selectedCompanyData?.intake?.can_apply && <>
                {!!disabledReason && <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>{disabledReason}</Text>}
                <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: !canSubmit, busy: loading }} disabled={!canSubmit}
                  style={[styles.submitButton, { backgroundColor: isDark ? colors.accent : colors.primary }, !canSubmit && styles.submitButtonDisabled]}
                  onPress={reviewVisible ? handleSubmit : () => { Keyboard.dismiss(); setExpandedDocument(null); setReviewVisible(true); }}>
                  <Text style={[styles.submitButtonText, { color: isDark ? colors.onAccent : "#FFFFFF" }]}>
                    {loading ? "Submitting…" : reviewVisible ? "Submit application" : "Review application"}
                  </Text>
                </TouchableOpacity>
              </>}
              {reviewVisible && <TouchableOpacity accessibilityRole="button" disabled={loading} onPress={() => setReviewVisible(false)} style={styles.textButton}>
                <Text style={{ color: colors.accent }}>Edit details</Text>
              </TouchableOpacity>}
            </View>}
          </View>
        </KeyboardAvoidingView>}
      </Modal>
    </View>
  );
}

export function FindCompanyHeader({ onBack }: { onBack: () => void }) {
  const { colors } = useTheme();
  return <View style={styles.header}>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel="Go back" onPress={onBack} style={styles.backButton}>
      <Ionicons name="arrow-back-outline" size={24} color={colors.textPrimary} />
    </TouchableOpacity>
    <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.textPrimary }]}>Find a company</Text>
    <View style={styles.headerRight} />
  </View>;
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
  backButton: { padding: 4 },
  headerTitle: { flex: 1, textAlign: "center", fontSize: 20, fontWeight: "700" },
  headerRight: { width: 32 },
  content: { paddingHorizontal: 20 },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 60,
  },
  loadingText: { marginTop: 12, fontSize: 14 },
  emptyContainer: { alignItems: "center", paddingVertical: 60 },
  emptyTitle: { fontSize: 18, fontWeight: "600", marginTop: 16 },
  emptyText: {
    fontSize: 14,
    textAlign: "center",
    marginTop: 8,
    paddingHorizontal: 40,
  },
  sectionLabel: { fontSize: 16, fontWeight: "600", marginBottom: 12 },

  modalOverlay: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 16, backgroundColor: "#00000088" },
  modalPanel: { width: "100%", maxWidth: 520, maxHeight: "100%", borderRadius: 18, borderWidth: 1, overflow: "hidden" },
  modalHeader: { flexDirection: "row", alignItems: "flex-start", gap: 8, borderBottomWidth: 1, padding: 16 },
  modalTitle: { fontSize: 21, fontWeight: "700", marginBottom: 4 },
  modalContent: { padding: 16, gap: 16 },
  modalFooter: { padding: 12, gap: 8, borderTopWidth: 1 },
  closeButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  documentField: { gap: 6 },
  attachmentCard: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 8 },
  attachmentHeader: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  attachmentIcon: { width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  attachmentStatus: { fontSize: 14, fontWeight: "600" },
  attachmentButton: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, padding: 10, borderRadius: 10 },
  attachmentButtonText: { flex: 1, fontWeight: "700" },
  fieldLabel: { fontSize: 15, fontWeight: "600" },
  flexText: { flex: 1, minWidth: 0 },
  input: { borderRadius: 10, padding: 12, fontSize: 15, borderWidth: 1, minHeight: 48 },
  picker: { flexDirection: "row", gap: 8, alignItems: "center", minHeight: 48, padding: 12, borderWidth: 1, borderRadius: 10 },
  options: { gap: 6 },
  textButton: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  submitButton: { padding: 14, borderRadius: 12, justifyContent: "center", alignItems: "center", minHeight: 48 },
  submitButtonDisabled: { opacity: 0.6 },
  submitButtonText: { fontSize: 16, fontWeight: "600", textAlign: "center" },
});
