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
  skills_wanted?: string[] | null;
  internship_positions?: string[] | null;
  industry: string;
  is_moa_signed: boolean;
  intake?: { capacity: number | null; accepted: number; remaining: number | null; status: string; can_apply: boolean };
}

interface InternshipRecommendations {
  status: "ready" | "resume_required" | "resume_text_unavailable";
  items: { company: Company; matched_skills: string[]; published_skill_count: number }[];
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

function attachmentName(doc: Document, type: AttachmentType) {
  return doc.original_filename || doc.description || (type === "resume" ? "Approved résumé" : "Approved application letter");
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
  const requiredColor = isDark ? colors.error : "#B91C1C";
  const { companyRequests, requestId } = useLocalSearchParams<{ companyRequests?: string; requestId?: string }>();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();

  const [loading, setLoading] = useState(false);
  const [companyOpen, setCompanyOpen] = useState(false);
  const [submissionResult, setSubmissionResult] = useState<ActionResult | null>(null);
  const [reviewVisible, setReviewVisible] = useState(false);
  const [expandedDocument, setExpandedDocument] = useState<AttachmentType | "position" | null>(null);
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
  const [matches, setMatches] = useState<InternshipRecommendations | null>();
  const [matchesRevision, setMatchesRevision] = useState(0);
  const [loadingCompanies, setLoadingCompanies] = useState(true);
  const [selectedCompany, setSelectedCompany] = useState<string>("");
  const [position, setPosition] = useState("");

  const [documents, setDocuments] = useState<Document[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [chosenResume, setSelectedResume] = useState<Document | null>(null);
  const [chosenLetter, setSelectedLetter] = useState<Document | null>(null);
  const [documentsUnavailable, setDocumentsUnavailable] = useState(false);
  const approvedResumes = documents.filter(doc => isApprovedAttachment(doc, "resume"));
  const approvedLetters = documents.filter(doc => isApprovedAttachment(doc, "application_letter"));
  const selectedResume = chosenResume ?? (approvedResumes.length === 1 ? approvedResumes[0] : null);
  const selectedLetter = chosenLetter ?? (approvedLetters.length === 1 ? approvedLetters[0] : null);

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

  useFocusEffect(useCallback(() => {
    let active = true;
    setMatches(undefined);
    void api.get<InternshipRecommendations>("/companies/internship-matches")
      .then(({ data }) => { if (active) setMatches(data); })
      .catch(() => { if (active) setMatches(null); });
    return () => { active = false; };
  }, [matchesRevision]));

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
    const approved = isResume ? approvedResumes : approvedLetters;
    const pending = documents.some(doc => doc.type === type && doc.verification_status === "pending");
    const rejected = documents.some(doc => doc.type === type && doc.verification_status === "rejected");
    const expanded = expandedDocument === type;
    const emptyChoice = isResume ? "Select an approved résumé" : "Select an approved application letter";
    const value = selected ? attachmentName(selected, type) : emptyChoice;
    const uploadLabel = rejected ? "Replace rejected file" : isResume ? "Upload résumé" : "Upload application letter";

    function chooseFile(doc: Document) {
      setSelected(doc);
      setExpandedDocument(null);
    }

    function renderOption(doc: Document) {
      const active = doc.id === selected?.id;
      return <TouchableOpacity key={doc.id} accessibilityRole="button"
        accessibilityState={{ selected: active }} onPress={() => chooseFile(doc)}
        style={[styles.attachmentRow, active && { backgroundColor: colors.accentMuted }]}>
        <Text style={[styles.flexText, { color: colors.textPrimary }]}>{attachmentName(doc, type)}</Text>
        {active && <Ionicons name="checkmark" size={18} color={colors.accent} />}
      </TouchableOpacity>;
    }

    return <View style={styles.documentField}>
      <Text accessibilityLabel={`${label}, required`} style={[styles.fieldLabel, { color: colors.textPrimary }]}>
        {label}<Text style={{ color: requiredColor }}>{" *"}</Text>
      </Text>
      {approved.length > 0 ? <>
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded }}
          accessibilityLabel={`${label}, required, ${value}`} onPress={() => setExpandedDocument(expanded ? null : type)}
          style={[styles.attachmentRow, styles.attachmentSelector, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}>
          <Text style={[styles.flexText, { color: selected ? colors.textPrimary : colors.textSecondary }]}>{value}</Text>
          <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.accent} />
        </TouchableOpacity>
        {expanded && <View style={[styles.attachmentOptions, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}>
          {approved.map(renderOption)}
        </View>}
      </> : !pending && <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${uploadLabel}: ${label}, required`}
        onPress={() => openAttachmentUpload(type)} style={[styles.attachmentRow, styles.attachmentSelector, { borderColor: colors.border, backgroundColor: colors.accentMuted }]}>
        <Ionicons name="cloud-upload-outline" size={18} color={colors.accent} />
        <Text style={[styles.flexText, { color: colors.accent, fontWeight: "600" }]}>{uploadLabel}</Text>
      </TouchableOpacity>}
      {pending && <View style={[styles.pendingBadge, { backgroundColor: `${colors.pending}26` }]}>
        <Text accessibilityLiveRegion="polite" style={[styles.attachmentStatus, { color: isDark ? colors.pending : "#713F12" }]}>
          {approved.length ? "Replacement pending review" : "Pending review"}
        </Text>
      </View>}
    </View>;
  }

  // -------- submit --------

  const handleSubmit = async () => {
    if (submissionGuard.current) return;
    if (checkingEligibility || !eligibility?.allowed) {
      return Alert.alert('Application unavailable', eligibility?.reason || 'Checking application eligibility.');
    }
    if (!selectedCompany) return Alert.alert("Error", "Please select a company");
    const intake = selectedCompanyData?.intake;
    if (!intake?.can_apply) return Alert.alert('Applications unavailable', intakeLabel(intake));
    if (!positionAvailable) return Alert.alert("Application unavailable", "Select a position listed by the company.");
    if (loadingDocs || documentsUnavailable) return;
    if (!selectedResume)
      return Alert.alert("Error", "Select your approved résumé.");
    if (!selectedLetter)
      return Alert.alert("Error", "Select your approved application letter.");

    submissionGuard.current = true;
    setLoading(true);
    try {
      const response = await api.post("/applications/", {
        company_id: selectedCompany,
        position,
        resume_id: selectedResume.id,
        application_letter_id: selectedLetter.id,
      });

      setCompanyOpen(false);
      setReviewVisible(false);
      setSubmissionResult({ title: 'Application submitted', detail: selectedCompanyData?.name,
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
      if (error.response?.status === 409) { setReviewVisible(false); setEligibilityRevision(value => value + 1); void fetchCompanies(); }
      const detail = error.response?.data?.detail;
      setSubmissionResult({ title: 'Application could not be submitted', status: 'rejected',
        detail: typeof detail === 'string' ? detail : 'Check your application details and try again.' });
    } finally {
      submissionGuard.current = false;
      setLoading(false);
    }
  };

  const selectedCompanyData = companies.find(company => company.id === selectedCompany)
    ?? matches?.items.find(match => match.company.id === selectedCompany)?.company;
  const positions = selectedCompanyData?.internship_positions ?? [];
  const positionAvailable = positions.includes(position);
  const positionExpanded = expandedDocument === "position";
  const canSubmit =
    eligibility?.allowed === true &&
    !checkingEligibility &&
    !!selectedCompany &&
    selectedCompanyData?.intake?.can_apply === true &&
    positionAvailable &&
    !!selectedResume &&
    !!selectedLetter &&
    !loadingDocs &&
    !documentsUnavailable &&
    !loading;

  const disabledReason = checkingEligibility ? "Checking eligibility…" : !eligibility?.allowed ? eligibility?.reason || "Contact your coordinator for help."
    : !selectedCompanyData?.intake?.can_apply ? intakeLabel(selectedCompanyData?.intake)
    : !positions.length ? "This company has not published internship positions yet."
    : !positionAvailable ? "Select an internship position."
    : loadingDocs ? "Checking your documents…" : documentsUnavailable ? "Retry loading your documents before applying."
    : !selectedResume ? "Select your current approved résumé."
    : !selectedLetter ? "Select your approved application letter." : "";
  const reviewRows = [
    ["Position", position],
    ["Résumé / CV", selectedResume ? attachmentName(selectedResume, "resume") : "Not attached"],
    ["Application Letter", selectedLetter ? attachmentName(selectedLetter, "application_letter") : "Not attached"],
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
        <View style={[styles.matchPanel, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.sectionLabel, { color: colors.textPrimary }]}>Internship matches</Text>
          <Text style={{ color: colors.textSecondary }}>Based on your approved résumé and the skills companies are looking for.</Text>
          {matches === undefined && <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>Finding matches…</Text>}
          {matches === null && <TouchableOpacity accessibilityRole="button" onPress={() => setMatchesRevision(value => value + 1)} style={styles.matchRow}>
            <Text style={{ color: colors.accent }}>Matches are unavailable. Try again</Text>
          </TouchableOpacity>}
          {matches?.status === "resume_required" && <Text style={{ color: colors.textSecondary }}>Matches appear after your résumé is approved.</Text>}
          {matches?.status === "resume_text_unavailable" && <Text style={{ color: colors.textSecondary }}>AIMS could not read text from your approved résumé.</Text>}
          {matches?.status === "ready" && (matches.items.length ? matches.items.map(({ company, matched_skills, published_skill_count }) => (
            <TouchableOpacity key={company.id} accessibilityRole="button" onPress={() => openCompany(company.id)}
              style={[styles.matchRow, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border }]}>
              <View style={styles.flexText}>
                <Text style={[styles.matchName, { color: colors.textPrimary }]}>{company.name}</Text>
                <Text style={{ color: colors.accent }}>{matched_skills.length} of {published_skill_count} skills matched</Text>
                <Text style={{ color: colors.textSecondary }}>{matched_skills.join(" · ")}</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={colors.accent} />
            </TouchableOpacity>
          )) : <Text style={{ color: colors.textSecondary }}>No available companies matched skills in your résumé.</Text>)}
        </View>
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
                {!!selectedCompanyData?.skills_wanted?.length && <View style={{ gap: 6 }}>
                  <Text style={{ color: colors.textPrimary, fontWeight: "700" }} accessibilityRole="header">Skills wanted</Text>
                  {selectedCompanyData.skills_wanted.map(skill => <Text key={skill} style={{ color: colors.textSecondary }}>{skill}</Text>)}
                </View>}
                {selectedCompanyData?.intake?.can_apply && <>
                  <View style={styles.documentField}>
                    <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>Internship position<Text style={{ color: requiredColor }}>{" *"}</Text></Text>
                    {positions.length ? <>
                      <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: positionExpanded }}
                        accessibilityLabel={`Internship position, required, ${positionAvailable ? position : "Select a position"}`}
                        style={[styles.attachmentRow, styles.attachmentSelector, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}
                        onPress={() => setExpandedDocument(positionExpanded ? null : "position")}>
                        <Text style={[styles.flexText, { color: positionAvailable ? colors.textPrimary : colors.textSecondary }]}>
                          {positionAvailable ? position : "Select a position"}
                        </Text>
                        <Ionicons name={positionExpanded ? "chevron-up" : "chevron-down"} size={18} color={colors.accent} />
                      </TouchableOpacity>
                      {positionExpanded && <View style={[styles.attachmentOptions, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}>
                        {positions.map(option => <TouchableOpacity key={option} accessibilityRole="button"
                          accessibilityState={{ selected: option === position }} style={styles.attachmentRow}
                          onPress={() => { setPosition(option); setExpandedDocument(null); }}>
                          <Text style={[styles.flexText, { color: colors.textPrimary }]}>{option}</Text>
                          {option === position && <Ionicons name="checkmark" size={18} color={colors.accent} />}
                        </TouchableOpacity>)}
                      </View>}
                    </> : <Text style={{ color: colors.textSecondary }}>No positions published</Text>}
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
  matchPanel: { borderWidth: 1, borderRadius: 16, padding: 16, marginBottom: 16, gap: 8 },
  matchRow: { flexDirection: "row", alignItems: "center", minHeight: 48, gap: 12, paddingVertical: 8 },
  matchName: { fontWeight: "600", marginBottom: 4 },
  sectionLabel: { fontSize: 16, fontWeight: "600", marginBottom: 12 },

  modalOverlay: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 16, backgroundColor: "#00000088" },
  modalPanel: { width: "100%", maxWidth: 520, maxHeight: "100%", borderRadius: 18, borderWidth: 1, overflow: "hidden" },
  modalHeader: { flexDirection: "row", alignItems: "flex-start", gap: 8, borderBottomWidth: 1, padding: 16 },
  modalTitle: { fontSize: 21, fontWeight: "700", marginBottom: 4 },
  modalContent: { padding: 16, gap: 16 },
  modalFooter: { padding: 12, gap: 8, borderTopWidth: 1 },
  closeButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  documentField: { gap: 6 },
  attachmentRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, padding: 12 },
  attachmentSelector: { borderWidth: 1, borderRadius: 10 },
  attachmentOptions: { borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  attachmentStatus: { fontSize: 14, fontWeight: "600" },
  pendingBadge: { alignSelf: "flex-start", maxWidth: "100%", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  fieldLabel: { fontSize: 15, fontWeight: "600" },
  flexText: { flex: 1, minWidth: 0 },
  textButton: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  submitButton: { padding: 14, borderRadius: 12, justifyContent: "center", alignItems: "center", minHeight: 48 },
  submitButtonDisabled: { opacity: 0.6 },
  submitButtonText: { fontSize: 16, fontWeight: "600", textAlign: "center" },
});
