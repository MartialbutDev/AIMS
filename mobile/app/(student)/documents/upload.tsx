import * as Sharing from 'expo-sharing';
import { uploadFileError } from '../../../src/utils/applicationFlow';
// app/(student)/documents/upload.tsx
import { submitWithRecovery, showSubmissionRecovery, submissionErrorMessage, SubmissionUnconfirmedError } from "../../../src/services/submissionRecovery";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState, useRef, useEffect, useCallback } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Image,
  Animated,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "../../../src/context/ThemeContext";
import { useDocumentPicker } from "../../../src/hooks/useDocumentPicker";
import api from "../../../src/services/api";
import { documentFeedback, documentUploadError } from "../../../src/utils/documentFeedback";
import { DocumentUploadResult, type DocumentUploadResponse } from "../../../src/components/DocumentUploadResult";

interface DocumentType {
  value: string;
  label: string;
}
type PendingUploads = Partial<Record<string, { id: string; filename: string | null }>>;

const APPLICATION_TYPES: DocumentType[] = [
  { value: "resume", label: "Resume/CV" },
  { value: "application_letter", label: "Application Letter" },
];
const PRE_DEPLOYMENT_TYPES: DocumentType[] = [
  { value: "orientation", label: "Orientation Certificate" },
  { value: "waiver", label: "Waiver / Consent" },
  { value: "medical_certificate", label: "Medical Certificate" },
  { value: "internship_plan", label: "Internship Plan" },
  { value: "internship_contract", label: "Internship Contract" },
];
const OTHER_TYPES: DocumentType[] = [{ value: "requirements", label: "Other" }];

export default function UploadDocumentScreen() {
  const { colors, isDark } = useTheme();
  const { type, applicationId, returnTo } = useLocalSearchParams<{ type?: string; applicationId?: string; returnTo?: string }>();
  const fromApplicationDraft = returnTo === 'application-draft';
  const legacyEndorsement = type === 'endorsement_letter' && Boolean(applicationId);
  const documentGroups = [
    { label: 'Application', items: legacyEndorsement ? [...APPLICATION_TYPES, { value: 'endorsement_letter', label: 'Endorsement Letter (earlier application)' }] : APPLICATION_TYPES },
    { label: 'Pre-deployment', items: PRE_DEPLOYMENT_TYPES },
    { label: 'Other documents', items: OTHER_TYPES },
  ];
  const documentTypes = documentGroups.flatMap(group => group.items);
  const presetType = typeof type === 'string' && documentTypes.some(item => item.value === type) ? type : '';

  const {
    selectedFile,
    pickImage,
    takePhoto,
    pickAnyFile,
    resetFile,
    isImage,
    isPDF,
  } = useDocumentPicker();

  type DraftUpload = { file: NonNullable<typeof selectedFile>; type: string };
  const [queued, setQueued] = useState<DraftUpload[]>([]);
  const [results, setResults] = useState<{ name: string; status: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadGuard = useRef(false), unknownSubmission = useRef(false);
  const [outcome, setOutcome] = useState<DocumentUploadResponse | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [showHelp, setShowHelp] = useState(false), [showTypes, setShowTypes] = useState(false);
  const locked = uploading || unconfirmed;
  async function viewSelectedFile() {
    if (!selectedFile) return;
    try {
      if (!await Sharing.isAvailableAsync()) { Alert.alert('Preview unavailable', 'Open this file using a document viewer on your phone.'); return; }
      await Sharing.shareAsync(selectedFile.uri, { mimeType: selectedFile.type, dialogTitle: 'View document' });
    } catch { Alert.alert('Could not open file', 'Choose another copy or try again.'); }
  }
  const [selectedType, setSelectedType] = useState<string>(presetType);
  const fileError = selectedFile
    ? selectedType === "internship_contract" && !/\.pdf$/i.test(selectedFile.name)
      ? "Choose a signed PDF for the Internship Contract."
      : uploadFileError(selectedFile)
    : "";
  const [pending, setPending] = useState<PendingUploads>({});
  const [pendingRevision, setPendingRevision] = useState(0);
  const [checkingPending, setCheckingPending] = useState(true);
  const [pendingError, setPendingError] = useState(false);
  const pendingFile = pending[selectedType];
  const typeQueued = queued.some(item => item.type === selectedType);
  const fileTypeBlocked = Boolean(pendingFile || typeQueued);
  const queuedBlocked = queued.some(item => Boolean(pending[item.type]));
  const refreshPending = () => setPendingRevision(version => version + 1);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    setCheckingPending(true);
    setPendingError(false);
    api.get<PendingUploads>('/documents/pending-uploads', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setPending(data); })
      .catch(() => { if (!controller.signal.aborted) setPendingError(true); })
      .finally(() => { if (!controller.signal.aborted) setCheckingPending(false); });
    return () => controller.abort();
  }, [pendingRevision]));
  const [uploadProgress, setUploadProgress] = useState(0);

  const [identifying, setIdentifying] = useState(false);
  const [suggestion, setSuggestion] = useState<{ fileUri: string; type: string | null; message: string } | null>(null);
  const [identifyAttempt, setIdentifyAttempt] = useState(0);
  const currentSuggestion = suggestion?.fileUri === selectedFile?.uri ? suggestion : null;
  const suggestedType = documentTypes.find((type) => type.value === currentSuggestion?.type);

  useEffect(() => {
    const controller = new AbortController();
    if (!selectedFile) {
      setIdentifying(false);
      setSuggestion(null);
      return () => controller.abort();
    }
    if (uploadFileError(selectedFile)) { setIdentifying(false); setSuggestion(null); return () => controller.abort(); }
    const file = selectedFile;
    setIdentifying(true);
    setSuggestion(null);
    const form = new FormData();
    form.append("file", { uri: file.uri, name: file.name, type: file.type || "application/octet-stream" } as any);
    api.post<{ suggested_type: string | null; message: string }>("/documents/identify", form, {
      headers: { "Content-Type": "multipart/form-data" }, signal: controller.signal, timeout: 35000,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setSuggestion({ fileUri: file.uri, type: data.suggested_type, message: data.message });
    }).catch((error) => {
      if (!controller.signal.aborted) {
        const detail = error.response?.data?.detail;
        setSuggestion({ fileUri: file.uri, type: null, message: typeof detail === "string" ? detail : "Type suggestion is unavailable. You can select the type manually and continue." });
      }
    }).finally(() => { if (!controller.signal.aborted) setIdentifying(false); });
    return () => controller.abort();
  }, [selectedFile, identifyAttempt]);

  // Dropdown state
  const [dropdownVisible, setDropdownVisible] = useState(false);
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0, width: 0 });
  const [isSelecting, setIsSelecting] = useState(false);
  const buttonRef = useRef<View>(null);
  const fadeAnim = useRef(new Animated.Value(0)).current;

  const measureButton = () => {
    if (buttonRef.current) {
      buttonRef.current.measure(
        (x: number, y: number, width: number, height: number, pageX: number, pageY: number) => {
          setDropdownPosition({
            top: pageY + height + 2,
            left: pageX,
            width: width,
          });
        }
      );
    }
  };

  const toggleDropdown = () => {
    if (dropdownVisible) {
      closeDropdown();
    } else {
      setTimeout(() => {
        measureButton();
        setDropdownVisible(true);
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 150,
          useNativeDriver: true,
        }).start();
      }, 50);
    }
  };

  const closeDropdown = () => {
    Animated.timing(fadeAnim, {
      toValue: 0,
      duration: 100,
      useNativeDriver: true,
    }).start(() => {
      setDropdownVisible(false);
    });
  };

  const handleOutsidePress = () => {
    if (dropdownVisible) {
      closeDropdown();
    }
  };

  const handleSelectOption = async (option: "photos" | "documents") => {
    closeDropdown();
    setIsSelecting(true);

    try {
      let file = null;
      if (option === "photos") {
        file = await pickImage();
      } else {
        file = await pickAnyFile();
      }
      if (file) {
        console.log("✅ File selected:", file.name);
      } else {
        console.log("❌ User cancelled");
      }
    } catch (error) {
      console.error("Error selecting file:", error);
      Alert.alert("Error", "Failed to select file");
    } finally {
      setIsSelecting(false);
    }
  };

  async function addAnother() {
    if (locked || identifying) return;
    if (selectedFile) {
      if (!selectedType || fileError || fileTypeBlocked) return;
      setQueued(current => [...current, { file: selectedFile, type: selectedType }]);
      resetFile();
    }
    await pickAnyFile();
  }

  async function send(item: DraftUpload) {
    const data = new FormData();
    data.append('file', { uri: item.file.uri, name: item.file.name, type: item.file.type || 'application/octet-stream' } as any);
    data.append('document_type', item.type);
    return submitWithRecovery<DocumentUploadResponse>('/documents/upload', data, {
      timeout: 120000,
      onUploadProgress: event => {
        if (event.total) setUploadProgress(Math.round(event.loaded * 100 / event.total));
      },
    });
  }

  const handleUpload = async () => {
    if (uploadGuard.current || unknownSubmission.current || identifying || checkingPending || queuedBlocked ||
        fileError || (selectedFile && (!selectedType || fileTypeBlocked))) return;
    const items = selectedFile ? [...queued, { file: selectedFile, type: selectedType }] : queued;
    if (!items.length) return;
    const single = items.length === 1 && !queued.length;
    if (!single) {
      setQueued(items);
      setResults([]);
      resetFile();
    }
    uploadGuard.current = true;
    setUploading(true);
    let index = 0;
    async function drain(retry?: () => Promise<{ data: unknown }>): Promise<{ data: unknown }> {
      for (; index < items.length; index++) {
        const item = items[index];
        let result: DocumentUploadResponse;
        try {
          const response = retry ? await retry() : await send(item);
          result = response.data as DocumentUploadResponse;
        } catch (error) {
          if (error instanceof SubmissionUnconfirmedError) throw new SubmissionUnconfirmedError(() => drain(error.retry));
          unknownSubmission.current = false;
          uploadGuard.current = false;
          setUnconfirmed(false);
          throw error;
        }
        retry = undefined;
        if (single) return { data: result };
        const feedback = documentFeedback(result.status, result.student_feedback, result.document?.version_status);
        setResults(current => [...current, { name: item.file.name, status: feedback.status_label }]);
        setQueued(current => current.slice(1));
      }
      return { data: null };
    }
    function finish(data: unknown) {
      refreshPending();
      if (single) showUploadResult(data as DocumentUploadResponse);
      else {
        unknownSubmission.current = false;
        uploadGuard.current = false;
        setUnconfirmed(false);
      }
    }
    try {
      const { data } = await drain();
      finish(data);
    } catch (error) {
      if (error instanceof SubmissionUnconfirmedError) {
        unknownSubmission.current = true;
        setUnconfirmed(true);
        showSubmissionRecovery(error, () => router.replace('/(student)/documents'),
          'We could not confirm your upload. Retry the same submission or check Documents.', finish);
        return;
      }
      const alert = documentUploadError(submissionErrorMessage(error, 'Could not upload the document. Please try again.'));
      refreshPending();
      Alert.alert(alert.title, alert.message);
    } finally {
      if (!unknownSubmission.current) uploadGuard.current = false;
      setUploading(false);
      setUploadProgress(0);
    }
  };

  function showUploadResult(result: DocumentUploadResponse) {
    unknownSubmission.current = false;
    uploadGuard.current = false;
    setUnconfirmed(false);
    setOutcome(result);
    if (result.status !== 'rejected') {
      resetFile();
      setSelectedType(presetType);
    }
  }

  const uploadDisabled = locked || identifying || checkingPending || queuedBlocked || (!selectedFile && !queued.length) ||
    (!!selectedFile && (!selectedType || !!fileError || fileTypeBlocked));

  const renderFilePreview = () => {
    if (!selectedFile) return null;

    if (isImage(selectedFile)) {
      return (
        <View style={[styles.imagePreview, { backgroundColor: colors.card }]}>
          <Image source={{ uri: selectedFile.uri }} resizeMode="contain" style={styles.previewImage} />
          <TouchableOpacity
            style={[styles.removeFileButton, { backgroundColor: colors.card }]}
            disabled={locked}
            onPress={resetFile}
          >
            <Ionicons name="close-circle" size={24} color={colors.error} />
          </TouchableOpacity>
        </View>
      );
    }

    if (isPDF(selectedFile)) {
      return (
        <View style={[styles.pdfPreview, { backgroundColor: colors.card }]}>
          <Ionicons name="document-text-outline" size={64} color={colors.accent} />
          <Text style={[styles.pdfName, { color: colors.textPrimary }]} numberOfLines={2}>
            {selectedFile.name}
          </Text>
          <Text style={[styles.pdfSize, { color: colors.textSecondary }]}>
            {((selectedFile.size || 0) / 1024).toFixed(2)} KB
          </Text>
          <TouchableOpacity
            style={[styles.removeFileButton, { backgroundColor: colors.card }]}
            disabled={locked}
            onPress={resetFile}
          >
            <Ionicons name="close-circle" size={24} color={colors.error} />
          </TouchableOpacity>
        </View>
      );
    }

    return (
      <View style={[styles.filePreview, { backgroundColor: colors.card }]}>
        <Ionicons name="document-outline" size={48} color={colors.accent} />
        <Text style={[styles.fileName, { color: colors.textPrimary }]} numberOfLines={2}>
          {selectedFile.name}
        </Text>
        <TouchableOpacity
          style={[styles.removeFileButton, { backgroundColor: colors.card }]}
          onPress={resetFile}
        >
          <Ionicons name="close-circle" size={24} color={colors.error} />
        </TouchableOpacity>
      </View>
    );
  };

  const DocumentTypeSelector = () => (
    <View style={styles.typeSelector}>
      {documentGroups.map(group => <View key={group.label} style={{ gap: 8 }}><Text style={{ color: colors.textPrimary, fontWeight: "700" }}>{group.label}</Text>{group.items.map((type) => (
        <TouchableOpacity
          key={type.value}
          style={[
            styles.typeChip,
            {
              backgroundColor: selectedType === type.value ? colors.accent : colors.card,
              borderColor: selectedType === type.value ? colors.accent : suggestedType?.value === type.value ? "#FFC629" : colors.border,
              borderWidth: suggestedType?.value === type.value ? 2 : 1,
            },
          ]}
          disabled={locked}
          accessibilityLabel={`${type.label}${suggestedType?.value === type.value ? ", suggested type" : ""}`}
          accessibilityState={{ selected: selectedType === type.value, disabled: uploading }}
          onPress={() => { setSelectedType(type.value); setShowTypes(false); }}
          activeOpacity={0.7}
        >
          <Text
            style={[
              styles.typeChipText,
              {
                color: selectedType === type.value ? colors.onAccent : colors.textSecondary,
              },
            ]}
          >
            {type.label}{pending[type.value] ? ' · Pending review' : ''}
          </Text>
          {suggestedType?.value === type.value && <Text style={{ color: selectedType === type.value ? colors.onAccent : colors.textPrimary, fontSize: 10, marginTop: 3 }}>Suggested</Text>}
        </TouchableOpacity>
      ))}</View>)}
    </View>
  );

  const Dropdown = () => {
    if (!dropdownVisible) return null;

    return (
      <>
        <TouchableOpacity
          style={styles.dropdownOverlay}
          activeOpacity={1}
          onPress={handleOutsidePress}
        />

        <Animated.View
          style={[
            styles.dropdownContainer,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              top: dropdownPosition.top,
              left: dropdownPosition.left,
              width: dropdownPosition.width || 200,
              opacity: fadeAnim,
              shadowColor: "#000",
              transform: [
                {
                  scale: fadeAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.95, 1],
                  }),
                },
              ],
            },
          ]}
        >
          <TouchableOpacity
            style={[styles.dropdownItem, { borderBottomColor: colors.border }]}
            onPress={() => handleSelectOption("photos")}
            activeOpacity={0.7}
            disabled={isSelecting}
          >
            <View style={[styles.dropdownIcon, { backgroundColor: `${colors.primary}15` }]}>
              <Ionicons name="images-outline" size={20} color={colors.accent} />
            </View>
            <View style={styles.dropdownTextContainer}>
              <Text style={[styles.dropdownItemText, { color: colors.textPrimary }]}>
                Photos
              </Text>
              <Text style={[styles.dropdownItemSubtext, { color: colors.textSecondary }]}>
                Gallery
              </Text>
            </View>
            <Ionicons name="chevron-forward-outline" size={16} color={colors.textSecondary} />
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.dropdownItem, { borderBottomColor: colors.border }]}
            onPress={() => handleSelectOption("documents")}
            activeOpacity={0.7}
            disabled={isSelecting}
          >
            <View style={[styles.dropdownIcon, { backgroundColor: `${colors.primary}15` }]}>
              <Ionicons name="document-text-outline" size={20} color={colors.accent} />
            </View>
            <View style={styles.dropdownTextContainer}>
              <Text style={[styles.dropdownItemText, { color: colors.textPrimary }]}>
                Documents
              </Text>
              <Text style={[styles.dropdownItemSubtext, { color: colors.textSecondary }]}>
                PDF
              </Text>
            </View>
            <Ionicons name="chevron-forward-outline" size={16} color={colors.textSecondary} />
          </TouchableOpacity>
        </Animated.View>
      </>
    );
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={isDark ? "light" : "dark"} />

      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close upload" disabled={uploading}
          onPress={() => router.canGoBack() ? router.back() : router.replace('/(student)/documents')} style={styles.backButton}>
          <Ionicons name="close-outline" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
          Upload Document
        </Text>
        <View style={styles.headerRight} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {fromApplicationDraft && <Text style={{ color: colors.textSecondary, marginBottom: 12 }}>After uploading, return to your application to attach the file once it’s approved.</Text>}
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: showHelp }} onPress={() => setShowHelp(value => !value)} style={{ minHeight: 44, justifyContent: 'center', marginBottom: 12 }}><Text style={{ color: colors.accent, fontWeight: '600' }}>Document review help</Text></TouchableOpacity>
        {showHelp && <View style={{ padding: 16, marginBottom: 18, gap: 10, borderRadius: 12, backgroundColor: colors.card }}>
          <Text style={{ color: colors.textSecondary, lineHeight: 21 }}>Pending review: wait for your coordinator.</Text>
          <Text style={{ color: colors.textSecondary, lineHeight: 21 }}>Current approved: the active file for this requirement.</Text>
          <Text style={{ color: colors.textSecondary, lineHeight: 21 }}>Pending replacement: your approved file stays active.</Text>
          <Text style={{ color: colors.textSecondary, lineHeight: 21 }}>Rejected: read the feedback and upload a corrected copy.</Text>
          <Text style={{ color: colors.textSecondary, lineHeight: 21 }}>Submitted applications keep their original files. Text checks do not authenticate signatures.</Text>
        </View>}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
            Select Document
          </Text>
          <Text style={{ color: colors.textSecondary, fontSize: 12, lineHeight: 18, marginBottom: 12 }}>{selectedType === "internship_contract" ? "Choose the signed PDF · Up to 10 MB." : "Choose a clear, complete copy. PDF, JPG or PNG · Up to 10 MB."}</Text>

          {selectedFile ? (
            <View>
              {renderFilePreview()}
              <Text style={{ color: colors.textPrimary, fontSize: 14, lineHeight: 21, marginTop: 10 }}>{selectedFile.name}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 10 }}>
                <TouchableOpacity accessibilityRole="button" disabled={locked} onPress={viewSelectedFile} style={{ minHeight: 44, padding: 12 }}><Text style={{ color: colors.accent, fontWeight: '600' }}>View</Text></TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" disabled={locked || Boolean(pendingFile)} onPress={() => void pickAnyFile()} style={{ minHeight: 44, padding: 12 }}><Text style={{ color: colors.accent, fontWeight: '600' }}>Change</Text></TouchableOpacity>
              </View>
            </View>
          ) : (
            <View
              style={[
                styles.pickerContainer,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Ionicons name="cloud-upload-outline" size={48} color={colors.textSecondary} />
              <Text style={[styles.pickerTitle, { color: colors.textPrimary }]}>
                Choose a document
              </Text>
              <Text style={[styles.pickerSubtitle, { color: colors.textSecondary }]}>
                {selectedType === "internship_contract" ? "Supports: PDF" : "Supports: Images (JPG, PNG) and PDF"}
              </Text>
              <View style={styles.pickerButtons}>
                <TouchableOpacity
                  style={[styles.pickerButton, { backgroundColor: colors.primary }, isDark && { backgroundColor: false ? colors.surfaceTertiary : colors.accent }]}
                  onPress={takePhoto}
                  disabled={locked || Boolean(pendingFile)}
                  activeOpacity={0.8}
                >
                  <Ionicons name="camera-outline" size={20} color={isDark ? (false ? colors.textSecondary : colors.onAccent) : "#FFFFFF"} />
                  <Text style={[styles.pickerButtonText, isDark && { color: (false ? colors.textSecondary : colors.onAccent) }]}>Camera</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  ref={buttonRef}
                  style={[styles.pickerButton, { backgroundColor: colors.primary }, isDark && { backgroundColor: false ? colors.surfaceTertiary : colors.accent }]}
                  onPress={toggleDropdown}
                  disabled={locked || Boolean(pendingFile)}
                  activeOpacity={0.8}
                >
                  <Ionicons name="folder-outline" size={20} color={isDark ? (false ? colors.textSecondary : colors.onAccent) : "#FFFFFF"} />
                  <Text style={[styles.pickerButtonText, isDark && { color: (false ? colors.textSecondary : colors.onAccent) }]}>Choose File</Text>
                  <Ionicons
                    name={dropdownVisible ? "chevron-up-outline" : "chevron-down-outline"}
                    size={16}
                    color={isDark ? (false ? colors.textSecondary : colors.onAccent) : "#FFFFFF"}
                  />
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>

        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
            Document Type
          </Text>
          {selectedFile && <View accessibilityLiveRegion="polite" style={{ padding: 15, marginBottom: 16, borderRadius: 12, borderWidth: 1, borderColor: suggestedType ? "#FFC629" : colors.border, backgroundColor: colors.card }}>
          {identifying ? <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><ActivityIndicator size="small" color={colors.accent} /><Text style={{ color: colors.textPrimary, flex: 1 }}>Checking document type…</Text></View> : <>
            <Text style={{ color: colors.textPrimary, fontWeight: "700", marginBottom: 6 }}>{suggestedType ? `Suggested: ${suggestedType.label}` : "Choose the document type"}</Text>
            <Text style={{ color: colors.textSecondary, fontSize: 12, lineHeight: 18 }}>{suggestedType ? "Check the type before uploading." : "Select the document type to continue."}</Text>
            {suggestedType && selectedType !== suggestedType.value && <TouchableOpacity accessibilityRole="button" disabled={locked} onPress={() => setSelectedType(suggestedType.value)} style={[{ alignSelf: "flex-start", backgroundColor: colors.primary, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, marginTop: 12 }, isDark && { backgroundColor: Boolean(locked) ? colors.surfaceTertiary : colors.accent }]}><Text style={[{ color: "#FFFFFF", fontWeight: "700" }, isDark && { color: (Boolean(locked) ? colors.textSecondary : colors.onAccent) }]}>Use {suggestedType.label}</Text></TouchableOpacity>}
            {suggestedType && selectedType === suggestedType.value && <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 8 }}>Suggested type selected. You can change it below.</Text>}
            {!suggestedType && <TouchableOpacity accessibilityRole="button" disabled={locked} onPress={() => setIdentifyAttempt((value) => value + 1)} style={{ alignSelf: "flex-start", paddingVertical: 10 }}><Text style={{ color: colors.accent, fontWeight: "600" }}>Check again</Text></TouchableOpacity>}
          </>}
        </View>}
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: showTypes, disabled: locked }} disabled={locked} onPress={() => setShowTypes(value => !value)} style={{ minHeight: 48, padding: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}><Text style={{ color: colors.textPrimary, fontWeight: '600' }}>{documentTypes.find(item => item.value === selectedType)?.label || 'Choose document type'} · Change</Text></TouchableOpacity>
        {showTypes && <DocumentTypeSelector />}
        {pendingFile && <View accessibilityLiveRegion="polite" style={{ marginTop: 12, padding: 14, borderRadius: 10, backgroundColor: colors.card }}>
          <Text style={{ color: colors.textPrimary, fontWeight: '700' }}>{pendingFile.filename || documentTypes.find(item => item.value === selectedType)?.label}</Text>
          <Text style={{ color: colors.textSecondary, lineHeight: 21 }}>Your document is awaiting review. You can upload a new copy if it’s returned.</Text>
          <TouchableOpacity accessibilityRole="button" onPress={() => router.push({ pathname: '/(student)/documents/[id]', params: { id: pendingFile.id } })} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.accent }}>View submitted document</Text></TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" onPress={refreshPending} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.accent }}>Refresh status</Text></TouchableOpacity>
        </View>}
        {pendingError && <View><Text accessibilityRole="alert" style={{ color: colors.textSecondary }}>Could not check pending uploads. AIMS will check when you submit.</Text><TouchableOpacity accessibilityRole="button" onPress={refreshPending} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.accent }}>Refresh status</Text></TouchableOpacity></View>}
        {selectedFile && typeQueued && <Text style={{ color: colors.textSecondary }}>You already added this document type. Choose a different type or remove the queued file.</Text>}
        </View>

        {!!fileError && <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 21, marginBottom: 12 }}>{fileError}</Text>}
        {unconfirmed && <View style={{ padding: 14, backgroundColor: colors.card, marginBottom: 12 }}><Text style={{ color: colors.textPrimary, lineHeight: 21 }}>Check Documents before starting another upload.</Text><TouchableOpacity accessibilityRole="button" onPress={() => router.replace('/(student)/documents')} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.accent, fontWeight: '600' }}>View documents</Text></TouchableOpacity></View>}
        {queued.map((item, index) => <View key={index} style={{ paddingVertical: 8 }}>
          <Text style={{ color: colors.textPrimary }}>{item.file.name} · {documentTypes.find(entry => entry.value === item.type)?.label || item.type}{pending[item.type] ? ' · Awaiting review' : ''}</Text>
          <TouchableOpacity accessibilityRole="button" disabled={locked} onPress={() => setQueued(current => current.filter((_, position) => index !== position))} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: colors.accent }}>Remove</Text>
          </TouchableOpacity>
        </View>)}
        {results.map((item, index) => <Text key={index} accessibilityLiveRegion="polite" style={{ color: colors.textPrimary, paddingVertical: 8 }}>{item.name} · {item.status}</Text>)}
        {!selectedFile && !queued.length && <Text style={{ color: colors.textSecondary, marginBottom: 10 }}>Choose a file to upload.</Text>}
        {selectedFile && !selectedType && <Text style={{ color: colors.textSecondary, marginBottom: 10 }}>Select the document type.</Text>}
        {uploading && uploadProgress > 0 && (
          <View style={styles.progressSection}>
            <View style={[styles.progressBar, { backgroundColor: colors.border }]}>
              <View
                style={[
                  styles.progressFill,
                  { width: `${uploadProgress}%`, backgroundColor: colors.primary },
                ]}
              />
            </View>
            <Text style={[styles.progressText, { color: colors.textSecondary }]}>
              {uploadProgress}% Uploaded
            </Text>
          </View>
        )}

        <TouchableOpacity accessibilityRole="button" disabled={locked || identifying || Boolean(pendingFile) || (!!selectedFile && (!selectedType || !!fileError || typeQueued))}
          onPress={() => void addAnother()} style={{ minHeight: 44, justifyContent: 'center', alignItems: 'center', marginBottom: 8 }}>
          <Text style={{ color: colors.accent, fontWeight: '700' }}>Upload another document</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.uploadButton,
            { backgroundColor: colors.primary },
            (uploadDisabled) && styles.uploadButtonDisabled, isDark && { backgroundColor: uploadDisabled ? colors.surfaceTertiary : colors.accent }]}
          onPress={handleUpload}
          disabled={uploadDisabled}
          activeOpacity={0.8}
        >
          {uploading ? (
            <ActivityIndicator color={isDark ? (uploadDisabled ? colors.textSecondary : colors.onAccent) : "#FFFFFF"} />
          ) : (
            <>
              <Ionicons name="cloud-upload-outline" size={24} color={isDark ? (uploadDisabled ? colors.textSecondary : colors.onAccent) : "#FFFFFF"} />
              <Text style={[styles.uploadButtonText, isDark && { color: uploadDisabled ? colors.textSecondary : colors.onAccent }]}>Upload document</Text>
            </>
          )}
        </TouchableOpacity>

      </ScrollView>

      <Dropdown />
      {outcome && <DocumentUploadResult result={outcome} close={() => setOutcome(null)}
        openDocument={outcome.document?.id ? () => {
          setOutcome(null);
          router.push({ pathname: '/(student)/documents/[id]', params: { id: outcome.document!.id } });
        } : undefined}
        returnToDraft={fromApplicationDraft ? () => {
          if (router.canGoBack()) router.back();
          else router.replace('/(student)/applications/new');
        } : undefined}
        returnToApplication={applicationId ? () => {
          setOutcome(null);
          router.dismissTo({ pathname: '/(student)/applications/[id]', params: { id: applicationId } });
        } : undefined} />}
    </SafeAreaView>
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
  backButton: { padding: 4 },
  headerTitle: { flex: 1, textAlign: "center", fontSize: 20, fontWeight: "700" },
  headerRight: { width: 32 },
  content: { paddingHorizontal: 20, paddingBottom: 30 },
  section: { marginBottom: 20 },
  sectionTitle: { fontSize: 16, fontWeight: "600", marginBottom: 12 },
  pickerContainer: {
    borderRadius: 16,
    padding: 24,
    alignItems: "center",
    borderWidth: 2,
    borderStyle: "dashed",
  },
  pickerTitle: { fontSize: 16, fontWeight: "600", marginTop: 12 },
  pickerSubtitle: { fontSize: 13, marginTop: 4 },
  pickerButtons: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 16, width: "100%" },
  pickerButton: {
    minHeight: 48,
    flexBasis: 140,
    flexDirection: "row",
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
  pickerButtonText: { color: "#FFFFFF", fontSize: 14, fontWeight: "500" },
  imagePreview: {
    position: "relative",
    width: "100%",
    alignItems: "center",
    borderRadius: 12,
    padding: 8,
  },
  previewImage: { width: "100%", height: 200, borderRadius: 12, resizeMode: "contain" },
  pdfPreview: { padding: 20, borderRadius: 12, alignItems: "center", minHeight: 150 },
  pdfName: { fontSize: 14, fontWeight: "500", marginTop: 8, textAlign: "center" },
  pdfSize: { fontSize: 12, marginTop: 4 },
  filePreview: { padding: 20, borderRadius: 12, alignItems: "center", minHeight: 120 },
  fileName: { fontSize: 14, fontWeight: "500", marginTop: 8, textAlign: "center" },
  removeFileButton: { position: "absolute", top: -10, right: -10, borderRadius: 12 },
  typeSelector: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  typeChip: {
    maxWidth: "100%",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
  },
  typeChipText: { flexShrink: 1, fontSize: 13, fontWeight: "500" },
  ocrSection: { marginBottom: 20 },
  ocrHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  ocrTitle: { fontSize: 16, fontWeight: "600" },
  ocrCard: { borderRadius: 12, padding: 14, borderWidth: 1 },
  ocrText: { fontSize: 14, lineHeight: 20 },
  ocrStatus: { marginTop: 10, paddingTop: 10, borderTopWidth: 1 },
  ocrStatusText: { fontSize: 13, fontWeight: "600" },
  verifiedText: { color: "#22C55E" },
  pendingText: { color: "#F59E0B" },
  rejectedText: { color: "#EF4444" },
  progressSection: { marginBottom: 20 },
  progressBar: { height: 8, borderRadius: 4, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 4 },
  progressText: { fontSize: 12, marginTop: 6, textAlign: "center" },
  uploadButton: {
    flexDirection: "row",
    paddingVertical: 16,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    gap: 10,
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  uploadButtonDisabled: { opacity: 0.6, shadowOpacity: 0, elevation: 0 },
  uploadButtonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },
  infoNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 16,
    padding: 12,
    borderRadius: 12,
  },
  infoText: { fontSize: 12, flex: 1 },
  dropdownOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 998,
  },
  dropdownContainer: {
    position: "absolute",
    borderRadius: 12,
    borderWidth: 1,
    shadowOpacity: 0.15,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
    overflow: "hidden",
    zIndex: 999,
    paddingVertical: 4,
  },
  dropdownItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
    borderBottomWidth: 0.5,
  },
  dropdownIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    justifyContent: "center",
    alignItems: "center",
  },
  dropdownTextContainer: { flex: 1 },
  dropdownItemText: { fontSize: 14, fontWeight: "500" },
  dropdownItemSubtext: { fontSize: 11, opacity: 0.6 },
});
