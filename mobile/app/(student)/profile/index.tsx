// app/(student)/profile/index.tsx
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState, useCallback, useRef } from "react";
import {
  Alert,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  ActivityIndicator,
  Image,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import { AccountHeader, AccountHero, ActionButton } from "../../../src/components/account/AccountUI";
import { GenderSelector } from "../../../src/components/account/GenderSelector";
import { genderLabel, isStudentGender, type Gender } from "../../../src/constants/profile";
import { APP_VERSION } from "../../../src/constants/app";

import { useTheme } from "../../../src/context/ThemeContext";
import { authService } from "../../../src/services/auth.service";
import { SkeletonProfile } from "../../../src/components/common/Skeleton";
import api from "../../../src/services/api";
import {
  onboardingService,
  type OnboardingStatus,
} from "../../../src/services/onboarding.service";

interface UserProfile {
  id: string;
  email: string;
  student_id: string;
  first_name: string;
  last_name: string;
  middle_name?: string | null;
  gender?: Gender | null;
  phone: string | null;
  role: string;
  is_active: boolean;
  is_verified: boolean;
  avatar_url?: string | null;
  created_at: string;
  updated_at: string | null;
}

interface Document {
  id: string;
  type: string;
  description: string;
  verification_status: string;
  version_status?: string;
  version_label?: string;
  is_current_approved?: boolean;
  created_at: string;
  file_path?: string;
}

export default function ProfileScreen({ guest }: { guest?: { back: () => void; signIn: () => void; explain: (action: string) => void; completion: () => void } } = {}) {
  const { colors, isDark } = useTheme();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [avatarUri, setAvatarUri] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [onboarding, setOnboarding] = useState<OnboardingStatus | null>(null);
  const [loadingOnboarding, setLoadingOnboarding] = useState(true);
  const [onboardingError, setOnboardingError] = useState(false);
  const onboardingRequestRef = useRef(0);

  const [editFirstName, setEditFirstName] = useState("");
  const [editLastName, setEditLastName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editMiddleName, setEditMiddleName] = useState("");
  const [editGender, setEditGender] = useState<Gender | null>(null);
  const savingRef = useRef(false);

  // Refresh coordinator details whenever the student opens the Profile tab.
  // A request ID prevents a previous screen visit from overwriting fresh data.
  const loadOnboarding = useCallback(async () => {
    if (guest) return;
    const requestId = ++onboardingRequestRef.current;
    setLoadingOnboarding(true);
    setOnboardingError(false);

    try {
      const status = await onboardingService.getStatus();

      if (requestId !== onboardingRequestRef.current) return;
      setOnboarding(status);
    } catch (error) {
      if (requestId !== onboardingRequestRef.current) return;
      console.error("Error loading coordinator assignment:", error);
      setOnboarding(null);
      setOnboardingError(true);
    } finally {
      if (requestId === onboardingRequestRef.current) {
        setLoadingOnboarding(false);
      }
    }
  }, [guest]);

  useFocusEffect(
    useCallback(() => {
      void loadOnboarding();

      return () => {
        onboardingRequestRef.current += 1;
      };
    }, [loadOnboarding])
  );

  // ✅ Fetch documents
  const loadDocuments = useCallback(async () => {
    try {
      setLoadingDocs(true);
      const response = await api.get("/documents/");
      setDocuments(response.data);
    } catch (error) {
      console.error("Error fetching documents:", error);
    } finally {
      setLoadingDocs(false);
    }
  }, []);

  const loadProfile = useCallback(async () => {
    if (guest) return;
    try {
      setLoading(true);
      
      const data = await authService.getCurrentUser();
      setProfile(data);
      setEditFirstName(data.first_name);
      setEditLastName(data.last_name);
      setEditPhone(data.phone || "");
      setEditMiddleName(data.middle_name || "");
      setEditGender(data.gender ?? null);
      
      const avatar = await authService.getAvatar();
      setAvatarUri(avatar || null);
      
      // ✅ Load documents
      await loadDocuments();
      
    } catch (error) {
      console.error("Error loading profile:", error);
      Alert.alert("Error", "Failed to load profile data");
    } finally {
      setLoading(false);
    }
  }, [loadDocuments, guest]);

  useFocusEffect(useCallback(() => { void loadProfile(); }, [loadProfile]));

  const refreshAvatar = async () => {
    const avatar = await authService.getAvatar();
    if (avatar) {
      setAvatarUri(avatar);
    }
  };

  const handleSave = async () => {
    if (!profile || savingRef.current) return;
    if (!editFirstName.trim() || !editLastName.trim()) {
      Alert.alert("Name required", "Enter your first and last name before saving.");
      return;
    }
    if (!isStudentGender(editGender)) {
      Alert.alert("Gender required", "Select Male or Female before saving.");
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const updated = await authService.updateProfile({
        first_name: editFirstName.trim(),
        middle_name: editMiddleName.trim() || null,
        gender: editGender,
        last_name: editLastName.trim(),
        phone: editPhone.trim() || null,
      });
      
      setProfile(updated);
      setEditing(false);
      Alert.alert("Success", "Profile updated successfully!");
      
      await loadProfile();
      
    } catch (error) {
      Alert.alert("Error", "Failed to update profile");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handlePickImage = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("Permission required", "Please allow access to your photo library");
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });

      if (!result.canceled) {
        const uri = result.assets[0].uri;
        
        setUploadingAvatar(true);
        setAvatarUri(uri);
        
        const updatedUser = await authService.uploadAvatar(uri);
        setProfile(updatedUser);
        
        await refreshAvatar();
        
        Alert.alert("Success", "Profile picture updated!");
      }
      
    } catch (error: any) {
      console.error("Avatar upload error:", error);
      Alert.alert("Error", error.message || "Failed to upload avatar");
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleDeleteAvatar = async () => {
    Alert.alert(
      "Remove Profile Picture",
      "Are you sure you want to remove your profile picture?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: async () => {
            try {
              await authService.deleteAvatar();
              setAvatarUri(null);
              setProfile(prev => prev ? { ...prev, avatar_url: null } : null);
              Alert.alert("Success", "Profile picture removed");
              await loadProfile();
            } catch (error) {
              Alert.alert("Error", "Failed to remove profile picture");
            }
          },
        },
      ]
    );
  };

  const handleLogout = () => {
    Alert.alert(
      "Logout",
      "Are you sure you want to logout?",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Logout", style: "destructive", onPress: async () => {
          try {
            await authService.logout();
            router.replace("/(auth)/login");
          } catch (error) {
            Alert.alert("Sign-out failed", error instanceof Error ? error.message : "Please try again.");
          }
        }},
      ]
    );
  };

  const handleChangePassword = () => {
    router.push("/(student)/profile/change-password" as any);
  };

  const renderReadOnlyField = (label: string, value: string | null) => (
    <View style={styles.fieldContainer}>
      <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[styles.fieldValue, { color: colors.textPrimary }]}>{value || "Not provided"}</Text>
    </View>
  );

  // ✅ Get status color
  const getStatusColor = (status: string) => {
    switch (status) {
      case "verified":
        return colors.success;
      case "rejected":
        return colors.error;
      default:
        return colors.warning;
    }
  };

  // ✅ Get status label
  const getStatusLabel = (status: string) => {
    return status.charAt(0).toUpperCase() + status.slice(1);
  };

  // ✅ Get document display name
  const getDocumentDisplayName = (type: string) => {
    return type.replace(/_/g, ' ').toUpperCase();
  };

  // ✅ Render Documents Section
  const renderDocumentsSection = () => {
    const verifiedCount = documents.filter(d => d.is_current_approved).length;
    const pendingCount = documents.filter(d => d.verification_status === 'pending').length;
    const rejectedCount = documents.filter(d => d.verification_status === 'rejected').length;

    return (
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
            My Documents
          </Text>
          <TouchableOpacity onPress={() => router.push("/(student)/documents")}>
            <Text style={[styles.seeAllText, { color: colors.accent }]}>
              See All
            </Text>
          </TouchableOpacity>
        </View>

        <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
          {loadingDocs ? (
            // Loading state
            <View style={styles.docLoadingContainer}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={[styles.docLoadingText, { color: colors.textSecondary }]}>
                Loading documents...
              </Text>
            </View>
          ) : documents.length === 0 ? (
            // Empty state
            <View style={styles.docEmptyContainer}>
              <Ionicons name="document-text-outline" size={40} color={colors.border} />
              <Text style={[styles.docEmptyText, { color: colors.textSecondary }]}>
                No documents uploaded yet
              </Text>
              <TouchableOpacity
                style={[styles.docUploadButton, { backgroundColor: colors.primary }, isDark && { backgroundColor: false ? colors.surfaceTertiary : colors.accent }]}
                onPress={() => router.push("/(student)/documents/upload")}
              >
                <Text style={[styles.docUploadButtonText, isDark && { color: (false ? colors.textSecondary : colors.onAccent) }]}>Upload Document</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <>
              {/* Document Stats */}
              <View style={styles.docStatsContainer}>
                <View style={styles.docStatItem}>
                  <Text style={[styles.docStatValue, { color: colors.textPrimary }]}>
                    {documents.length}
                  </Text>
                  <Text style={[styles.docStatLabel, { color: colors.textSecondary }]}>
                    Total
                  </Text>
                </View>
                <View style={[styles.docStatDivider, { backgroundColor: colors.border }]} />
                <View style={styles.docStatItem}>
                  <Text style={[styles.docStatValue, { color: colors.success }]}>
                    {verifiedCount}
                  </Text>
                  <Text style={[styles.docStatLabel, { color: colors.textSecondary }]}>
                    Approved
                  </Text>
                </View>
                <View style={[styles.docStatDivider, { backgroundColor: colors.border }]} />
                <View style={styles.docStatItem}>
                  <Text style={[styles.docStatValue, { color: colors.warning }]}>
                    {pendingCount}
                  </Text>
                  <Text style={[styles.docStatLabel, { color: colors.textSecondary }]}>
                    Pending
                  </Text>
                </View>
                <View style={[styles.docStatDivider, { backgroundColor: colors.border }]} />
                <View style={styles.docStatItem}>
                  <Text style={[styles.docStatValue, { color: colors.error }]}>
                    {rejectedCount}
                  </Text>
                  <Text style={[styles.docStatLabel, { color: colors.textSecondary }]}>
                    Rejected
                  </Text>
                </View>
              </View>

              {/* Document List (Recent 3) */}
              {documents.slice(0, 3).map((doc, index) => {
                const statusColor = doc.version_status === "superseded" ? colors.textSecondary : getStatusColor(doc.version_status?.startsWith("pending") ? "pending" : doc.verification_status);
                return (
                  <TouchableOpacity
                    key={doc.id}
                    style={[
                      styles.docItem,
                      index < documents.slice(0, 3).length - 1 && { borderBottomColor: colors.border }
                    ]}
                    onPress={() => router.push(`/(student)/documents/${doc.id}` as any)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.docItemLeft}>
                      <View style={[styles.docIcon, { backgroundColor: `${colors.primary}10` }]}>
                        <Ionicons name="document-text-outline" size={20} color={colors.accent} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.docName, { color: colors.textPrimary }]}>
                          {getDocumentDisplayName(doc.type)}
                        </Text>
                        <Text style={[styles.docDate, { color: colors.textSecondary }]}>
                          {new Date(doc.created_at).toLocaleDateString()}
                        </Text>
                      </View>
                    </View>
                    <View style={[
                      styles.docStatus,
                      { backgroundColor: `${statusColor}15` }
                    ]}>
                      <Text style={[
                        styles.docStatusText,
                        { color: statusColor }
                      ]}>
                        {doc.version_label || getStatusLabel(doc.verification_status)}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}

              {/* View All Button */}
              <TouchableOpacity
                style={[styles.viewAllButton, { borderColor: colors.border }]}
                onPress={() => router.push("/(student)/documents")}
              >
                <Text style={[styles.viewAllText, { color: colors.accent }]}>
                  View All Documents
                </Text>
                <Ionicons name="arrow-forward-outline" size={16} color={colors.accent} />
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>
    );
  };

  // Internship Information is read-only and comes from the onboarding API.
  const renderInternshipInformation = () => {
    const assignment = onboarding?.coordinator_assignment;
    const assigned =
      assignment?.status === "assigned" &&
      Boolean(assignment.coordinator_name?.trim());
    const pending = assignment?.status === "pending_assignment";

    const statusLabel = assigned
      ? "Assigned"
      : pending
        ? "Pending Assignment"
        : "Not Yet Eligible";

    const statusColor = assigned
      ? colors.success
      : pending
        ? colors.warning
        : colors.textSecondary;

    const coordinatorName = assigned
      ? assignment?.coordinator_name?.trim() || "Not assigned"
      : "Not assigned";

    const description = pending
      ? "Your coordinator assignment is pending."
      : "Your coordinator will be assigned after your Orientation Certificate and COR are verified and a matching Dean designation is available.";

    return (
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
          Internship Information
        </Text>

        <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
          {loadingOnboarding ? (
            <View style={styles.internshipLoading}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={[styles.docLoadingText, { color: colors.textSecondary }]}>
                Loading coordinator information...
              </Text>
            </View>
          ) : onboardingError ? (
            <View style={styles.internshipError}>
              <Text style={[styles.internshipHint, { color: colors.textSecondary }]}>
                Coordinator information is temporarily unavailable.
              </Text>
              <TouchableOpacity
                onPress={() => void loadOnboarding()}
                accessibilityRole="button"
                style={[styles.internshipRetry, { borderColor: colors.border }]}
              >
                <Ionicons name="refresh-outline" size={16} color={colors.accent} />
                <Text style={[styles.internshipRetryText, { color: colors.accent }]}>
                  Try Again
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <>
              <View style={styles.internshipHeader}>
                <View
                  style={[
                    styles.internshipIcon,
                    { backgroundColor: `${colors.primary}10` },
                  ]}
                >
                  <Ionicons
                    name="school-outline"
                    size={22}
                    color={colors.accent}
                  />
                </View>
                <View style={styles.internshipHeaderText}>
                  <Text style={[styles.internshipName, { color: colors.textPrimary }]}>
                    {coordinatorName}
                  </Text>
                  <Text style={[styles.internshipRole, { color: colors.textSecondary }]}>
                    Faculty Internship Coordinator
                  </Text>
                </View>
              </View>

              <View
                style={[
                  styles.internshipDivider,
                  { backgroundColor: colors.border },
                ]}
              />

              <View style={styles.internshipStatusRow}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  Assignment Status
                </Text>
                <View
                  style={[
                    styles.internshipStatusBadge,
                    { backgroundColor: `${statusColor}15` },
                  ]}
                >
                  <Text style={[styles.internshipStatusText, { color: statusColor }]}>
                    {statusLabel}
                  </Text>
                </View>
              </View>

              {!assigned && (
                <Text style={[styles.internshipHint, { color: colors.textSecondary }]}>
                  {description}
                </Text>
              )}
            </>
          )}
        </View>
      </View>
    );
  };

  // ✅ Skeleton Loader
  if (guest) {
    const sections = [
      { title: 'Personal Information', text: 'Sign in to view your student details.' },
      { title: 'Internship coordinator', text: 'Sign in to view your assigned coordinator.' },
      { title: 'Completion & archive', text: 'Review your internship completion records after signing in.' },
    ];
    return <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <AccountHeader title="My profile" onBack={guest.back} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <View style={[styles.avatarSection, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.avatar, { backgroundColor: colors.primary }]}><Ionicons name="person-outline" size={32} color="#FFFFFF" /></View>
          <Text style={[styles.studentName, { color: colors.textPrimary }]}>Guest</Text>
          <View style={styles.actionButtons}><ActionButton title="Sign in" onPress={guest.signIn} /></View>
        </View>
        <View style={styles.actionButtons}><ActionButton title="Edit profile" onPress={() => guest.explain('Edit profile')} /></View>
        {sections.map(section => <View key={section.title} style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>{section.title}</Text>
          <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            <Text style={{ color: colors.textSecondary }}>{section.text}</Text>
            {section.title === 'Completion & archive' && <ActionButton title="View completion" onPress={guest.completion} />}
          </View>
        </View>)}
      </ScrollView>
    </View>;
  }

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />
        <View style={styles.header}>
          <View style={styles.backButton} />
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>Profile</Text>
          <View style={styles.headerRight} />
        </View>
        <SkeletonProfile />
      </View>
    );
  }

  if (!profile) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />
        <View style={styles.centerContent}>
          <Ionicons name="person-outline" size={64} color={colors.border} />
          <Text style={[styles.errorText, { color: colors.textSecondary }]}>Failed to load profile</Text>
          <TouchableOpacity style={[styles.retryButton, { backgroundColor: colors.primary }, isDark && { backgroundColor: false ? colors.surfaceTertiary : colors.accent }]} onPress={loadProfile}>
            <Text style={[styles.retryButtonText, isDark && { color: (false ? colors.textSecondary : colors.onAccent) }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const fullName = `${profile.first_name} ${profile.last_name}`;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />

      <AccountHeader title={editing ? "Edit profile" : "My profile"} />

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        {editing && <View style={{ marginBottom: 20 }}><AccountHero icon="create-outline" title="Your details, up to date." description="Update your personal details and profile photo. Your student ID and email are managed by the school." label="PERSONAL INFORMATION" /></View>}
        <View style={[styles.avatarSection, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <TouchableOpacity 
            style={styles.avatarContainer} 
            onPress={handlePickImage}
            disabled={uploadingAvatar}
          >
            <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
              {uploadingAvatar ? (
                <ActivityIndicator size="large" color="#FFFFFF" />
              ) : avatarUri ? (
                <Image source={{ uri: avatarUri }} style={styles.avatarImage} />
              ) : (
                <Text style={styles.avatarText}>
                  {profile.first_name.charAt(0)}{profile.last_name.charAt(0)}
                </Text>
              )}
            </View>
            <View style={[styles.avatarBadge, { backgroundColor: colors.primary }]}>
              <Ionicons name="camera-outline" size={16} color="#FFFFFF" />
            </View>
          </TouchableOpacity>
          
          {avatarUri && (
            <TouchableOpacity
              style={[styles.deleteAvatarButton, { backgroundColor: `${colors.error}10` }]}
              onPress={handleDeleteAvatar}
            >
              <Ionicons name="trash-outline" size={14} color={colors.error} />
              <Text style={[styles.deleteAvatarText, { color: colors.error }]}>Remove</Text>
            </TouchableOpacity>
          )}
          
          <Text style={[styles.studentName, { color: colors.textPrimary }]}>{fullName}</Text>
          <Text style={[styles.studentId, { color: colors.textSecondary }]}>ID: {profile.student_id}</Text>
          <Text style={[styles.userRole, { color: colors.accent, backgroundColor: `${colors.primary}10` }]}>
            {profile.role.charAt(0).toUpperCase() + profile.role.slice(1)}
          </Text>
        </View>

        {!editing && <View style={styles.actionButtons}><ActionButton title="Edit profile" onPress={() => setEditing(true)} /></View>}

        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>Personal Information</Text>
          <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            {editing ? (
              <>
                <View style={styles.fieldContainer}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>First Name</Text>
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.textPrimary, borderColor: colors.border }]}
                    accessibilityLabel="First name"
                    maxLength={100}
                    editable={!saving}
                    value={editFirstName}
                    onChangeText={setEditFirstName}
                    placeholder="First name"
                    placeholderTextColor={colors.textSecondary}
                  />
                </View>
                <View style={styles.fieldContainer}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Middle Name (optional)</Text>
                  <TextInput style={[styles.input, { backgroundColor: colors.background, color: colors.textPrimary, borderColor: colors.border }]}
                    accessibilityLabel="Middle name (optional)" editable={!saving} maxLength={100}
                    value={editMiddleName} onChangeText={setEditMiddleName} autoComplete="additional-name" />
                </View>
                <View style={styles.fieldContainer}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Last Name</Text>
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.textPrimary, borderColor: colors.border }]}
                    accessibilityLabel="Last name"
                    maxLength={100}
                    editable={!saving}
                    value={editLastName}
                    onChangeText={setEditLastName}
                    placeholder="Last name"
                    placeholderTextColor={colors.textSecondary}
                  />
                </View>
                <View style={styles.fieldContainer}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Phone</Text>
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.textPrimary, borderColor: colors.border }]}
                    accessibilityLabel="Phone number"
                    maxLength={20}
                    editable={!saving}
                    value={editPhone}
                    onChangeText={setEditPhone}
                    placeholder="Phone number"
                    placeholderTextColor={colors.textSecondary}
                    keyboardType="phone-pad"
                  />
                </View>
                <GenderSelector value={editGender} onChange={setEditGender} disabled={saving} />
              </>
            ) : (
              <>
                {renderReadOnlyField("First Name", profile.first_name)}
                {renderReadOnlyField("Middle Name", profile.middle_name ?? null)}
                {renderReadOnlyField("Last Name", profile.last_name)}
                {renderReadOnlyField("Phone", profile.phone)}
                {renderReadOnlyField("Gender", genderLabel(profile.gender))}
              </>
            )}
          </View>
        </View>

        {editing && <View style={{ gap: 10, marginBottom: 20 }}>
          <ActionButton title={saving ? "Saving changes…" : "Save changes"} busy={saving} onPress={() => void handleSave()} />
          <ActionButton title="Cancel" secondary disabled={saving} onPress={() => { setEditing(false); setEditFirstName(profile.first_name); setEditLastName(profile.last_name); setEditPhone(profile.phone || ""); setEditMiddleName(profile.middle_name || ""); setEditGender(profile.gender ?? null); }} />
        </View>}

        {!editing && <>
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>Account Information</Text>
          <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            {renderReadOnlyField("Student ID", profile.student_id)}
            {renderReadOnlyField("Email", profile.email)}
            {renderReadOnlyField(
              "Role",
              profile.role.charAt(0).toUpperCase() + profile.role.slice(1)
            )}
            {renderReadOnlyField(
              "Joined",
              new Date(profile.created_at).toLocaleDateString()
            )}
          </View>
        </View>

        {renderInternshipInformation()}

        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>Internship Records</Text>
          <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Completion and archive"
              onPress={() => router.push("/(student)/completion")}
              activeOpacity={0.7}
              style={styles.menuItem}
            >
              <View style={[styles.menuItemLeft, { flex: 1 }]}>
                <Ionicons name="ribbon-outline" size={22} color={colors.accent} />
                <View style={{ flex: 1, marginLeft: 12, marginRight: 12 }}>
                  <Text style={{ color: colors.textPrimary, fontSize: 15, fontWeight: "600" }}>
                    Completion &amp; Archive
                  </Text>
                  <Text style={{ color: colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 4 }}>
                    Checklist, completion requests and past internships.
                  </Text>
                </View>
              </View>
              <Ionicons name="chevron-forward-outline" size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>

        {/* ✅ Documents Section */}
        {renderDocumentsSection()}

        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>Account Settings</Text>
          <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            <TouchableOpacity style={styles.menuItem} onPress={handleChangePassword}>
              <View style={styles.menuItemLeft}>
                <Ionicons name="key-outline" size={22} color={colors.accent} />
                <Text style={[styles.menuItemText, { color: colors.textPrimary }]}>Change Password</Text>
              </View>
              <Ionicons name="chevron-forward-outline" size={20} color={colors.textSecondary} />
            </TouchableOpacity>

            <View style={[styles.menuDivider, { backgroundColor: colors.border }]} />

            <TouchableOpacity style={styles.menuItem} onPress={() => router.push("/(student)/settings/privacy-security")}>
              <View style={styles.menuItemLeft}>
                <Ionicons name="shield-outline" size={22} color={colors.accent} />
                <Text style={[styles.menuItemText, { color: colors.textPrimary }]}>Privacy Settings</Text>
              </View>
              <Ionicons name="chevron-forward-outline" size={20} color={colors.textSecondary} />
            </TouchableOpacity>

            <View style={[styles.menuDivider, { backgroundColor: colors.border }]} />

            <TouchableOpacity style={styles.menuItem} onPress={() => router.push("/(student)/notifications/preferences")}>
              <View style={styles.menuItemLeft}>
                <Ionicons name="notifications-outline" size={22} color={colors.accent} />
                <Text style={[styles.menuItemText, { color: colors.textPrimary }]}>Notification Settings</Text>
              </View>
              <Ionicons name="chevron-forward-outline" size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>

        <TouchableOpacity 
          style={[styles.logoutButton, { backgroundColor: `${colors.error}10`, borderColor: `${colors.error}30` }]} 
          onPress={handleLogout}
        >
          <Ionicons name="log-out-outline" size={22} color={colors.error} />
          <Text style={[styles.logoutButtonText, { color: colors.error }]}>Logout</Text>
        </TouchableOpacity>

        <Text style={[styles.versionText, { color: colors.textSecondary }]}>{APP_VERSION}</Text>
        </>}
      </ScrollView>
      </KeyboardAvoidingView>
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
  errorText: {
    marginTop: 12,
    fontSize: 16,
  },
  retryButton: {
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 16,
  },
  retryButtonText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "600",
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
    width: 32,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 40,
    maxWidth: 680,
    width: "100%",
    alignSelf: "center",
  },
  avatarSection: {
    padding: 22,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    marginBottom: 20,
  },
  avatarContainer: {
    position: "relative",
    marginBottom: 8,
  },
  avatar: {
    width: 100,
    height: 100,
    borderRadius: 50,
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
  },
  avatarImage: {
    width: 100,
    height: 100,
    borderRadius: 50,
  },
  avatarText: {
    fontSize: 36,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  avatarBadge: {
    position: "absolute",
    bottom: 0,
    right: 0,
    width: 32,
    height: 32,
    borderRadius: 16,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
  deleteAvatarButton: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    marginTop: 4,
    gap: 4,
  },
  deleteAvatarText: {
    fontSize: 12,
    fontWeight: "500",
  },
  studentName: {
    fontSize: 22,
    fontWeight: "700",
    marginTop: 4,
  },
  studentId: {
    fontSize: 14,
    marginTop: 2,
  },
  userRole: {
    fontSize: 13,
    fontWeight: "500",
    marginTop: 4,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
  },
  actionButtons: {
    flexDirection: "column",
    gap: 12,
    marginBottom: 20,
  },
  actionButton: {
    flex: 1,
    flexDirection: "row",
    paddingVertical: 12,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  editButton: {
    backgroundColor: "#2563EB",
  },
  editButtonText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
    marginLeft: 8,
  },
  cancelButton: {
    borderWidth: 1,
  },
  cancelButtonText: {
    fontSize: 15,
    fontWeight: "600",
  },
  saveButton: {
    backgroundColor: "#2563EB",
  },
  saveButtonText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
    marginLeft: 8,
  },
  section: {
    marginBottom: 20,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "600",
    marginBottom: 8,
  },
  seeAllText: {
    fontSize: 13,
    fontWeight: "600",
  },
  sectionCard: {
    borderRadius: 20,
    padding: 18,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  fieldContainer: {
    marginBottom: 12,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: "500",
    marginBottom: 4,
  },
  fieldValue: {
    fontSize: 15,
  },
  input: {
    fontSize: 15,
    paddingHorizontal: 14,
    paddingVertical: 14,
    minHeight: 52,
    borderRadius: 14,
    borderWidth: 1,
  },
  menuItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 12,
  },
  menuItemLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  menuItemText: {
    fontSize: 15,
    marginLeft: 12,
  },
  menuDivider: {
    height: 1,
  },
  logoutButton: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 16,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  logoutButtonText: {
    fontSize: 16,
    fontWeight: "600",
    marginLeft: 10,
  },
  versionText: {
    textAlign: "center",
    fontSize: 12,
    opacity: 0.6,
  },
  // Read-only internship coordinator details
  internshipLoading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
  },
  internshipError: {
    alignItems: "flex-start",
    gap: 12,
  },
  internshipRetry: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 10,
  },
  internshipRetryText: {
    fontSize: 13,
    fontWeight: "600",
  },
  internshipHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  internshipIcon: {
    width: 48,
    height: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  internshipHeaderText: {
    flex: 1,
  },
  internshipName: {
    fontSize: 15,
    fontWeight: "600",
  },
  internshipRole: {
    marginTop: 3,
    fontSize: 12,
  },
  internshipDivider: {
    height: 1,
    marginVertical: 16,
  },
  internshipStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  internshipStatusBadge: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  internshipStatusText: {
    fontSize: 12,
    fontWeight: "600",
  },
  internshipHint: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 12,
  },

  // ✅ Document styles
  docLoadingContainer: {
    paddingVertical: 20,
    alignItems: "center",
  },
  docLoadingText: {
    marginTop: 8,
    fontSize: 13,
  },
  docEmptyContainer: {
    paddingVertical: 20,
    alignItems: "center",
  },
  docEmptyText: {
    fontSize: 14,
    marginTop: 8,
    marginBottom: 12,
  },
  docUploadButton: {
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 10,
  },
  docUploadButtonText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "600",
  },
  docStatsContainer: {
    flexDirection: "row",
    alignItems: "center",
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(0,0,0,0.05)",
    marginBottom: 12,
  },
  docStatItem: {
    flex: 1,
    alignItems: "center",
  },
  docStatValue: {
    fontSize: 18,
    fontWeight: "700",
  },
  docStatLabel: {
    fontSize: 10,
    marginTop: 2,
  },
  docStatDivider: {
    width: 1,
    height: 30,
  },
  docItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  docItemLeft: {
    flex: 1,
    marginRight: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  docIcon: {
    width: 36,
    height: 36,
    borderRadius: 8,
    justifyContent: "center",
    alignItems: "center",
  },
  docName: {
    fontSize: 14,
    fontWeight: "500",
  },
  docDate: {
    fontSize: 11,
    marginTop: 1,
  },
  docStatus: {
    maxWidth: "46%",
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 10,
  },
  docStatusText: {
    fontSize: 10,
    fontWeight: "600",
  },
  viewAllButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    marginTop: 4,
    borderWidth: 1,
    borderRadius: 10,
    gap: 6,
  },
  viewAllText: {
    fontSize: 13,
    fontWeight: "500",
  },
});
