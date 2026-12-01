// app/(student)/settings/guide-detail.tsx
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { useTheme } from "../../../src/context/ThemeContext";

interface GuideContent {
  id: string;
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  sections: {
    title: string;
    content: string;
    icon?: keyof typeof Ionicons.glyphMap;
  }[];
}

const guideContents: Record<string, GuideContent> = {
  "1": {
    "id": "1",
    "title": "Getting started",
    "icon": "rocket-outline",
    "sections": [
      {
        "title": "One student account",
        "icon": "person-add-outline",
        "content": "1. Get your account from your internship coordinator and change your initial password.\n2. Use that same account on mobile and the student web portal.\n3. Keep passwords and one-time codes private.\n4. Review your profile and active sign-in sessions in account settings."
      },
      {
        "title": "Browse before signing in",
        "icon": "briefcase-outline",
        "content": "Tap Explore as guest on the sign-in screen to browse companies accepting interns. Sign in after your coordinator imports your student account."
      },
      {
        "title": "Your academic term and next step",
        "icon": "grid-outline",
        "content": "Check the dashboard for your next step. If your program or term looks wrong, contact your coordinator."
      }
    ]
  },
  "2": {
    id: "2",
    title: "Apply to a company",
    icon: "briefcase-outline",
    sections: [
      { title: "Prepare your files", content: "Upload your résumé and application letter in Documents. An approved résumé is required. Attach your approved application letter if you have one." },
      { title: "Choose a company", content: "Open a company accepting interns, review your attachments, and submit." },
      { title: "Track the decision", content: "Check Applications for your coordinator’s Letter of Intent and the company’s decision." },
      { title: "Get ready for deployment", content: "After acceptance, complete the pre-deployment checklist. Your coordinator verifies the company’s Acceptance Letter and approves deployment. Check your confirmed start date and reporting instructions." },
    ],
  },
  "3": {
    id: "3",
    title: "Record attendance",
    icon: "calendar-outline",
    sections: [
      { title: "Check your start date", content: "You can clock in on your confirmed start date after your coordinator approves deployment." },
      { title: "Record your shift", content: "Capture your selfie and location when you clock in. Record breaks and clock out when your shift ends." },
    ],
  },
  "4": {
    id: "4",
    title: "Submit a weekly journal",
    icon: "book-outline",
    sections: [
      { title: "Prepare your entry", content: "Enter the week number and attach one PDF per entry." },
      { title: "Submit your entry", content: "Submit it for coordinator review and check the status in Weekly Journals." },
    ],
  },
  "5": {
    id: "5",
    title: "Upload a document",
    icon: "documents-outline",
    sections: [
      { title: "Choose your files", content: "Open Documents and select Upload document. Choose the document type and file. Add another document if needed." },
      { title: "Check the result", content: "Check the review status after uploading. Your current approved file stays active while a replacement is reviewed." },
    ],
  },
  "6": {
    "id": "6",
    "title": "Completion and archive",
    "icon": "ribbon-outline",
    "sections": [
      {
        "title": "Check eligibility",
        "icon": "list-outline",
        "content": "Open Profile → Completion & archive, or use the dashboard Internship Progress shortcut. Review the checklist for your deployment and academic term: approved attendance hours, journals, required documents and any outstanding reviews. Resolve missing items and returned feedback first."
      },
      {
        "title": "Request and confirm completion",
        "icon": "business-outline",
        "content": "Request completion when eligible. You can submit the company-issued certificate or wait for your supervisor to upload it. Your supervisor evaluates your internship and confirms your completion. If your request is returned, read the feedback and resubmit when ready."
      },
      {
        "title": "Final approval and archive",
        "icon": "school-outline",
        "content": "After company confirmation, your coordinator reviews your completion. Open your certificate and completed record in Completion & archive when available. Check USTP PRISM for your official grade."
      }
    ]
  }
};

const guideActions = {
  '2': { label: 'Browse companies', path: '/(student)/applications/new' },
  '3': { label: 'Open Attendance', path: '/(student)/dtr' },
  '4': { label: 'Open Weekly Journals', path: '/(student)/journals' },
  '5': { label: 'Open document upload', path: '/(student)/documents/upload' },
  '6': { label: 'Open Completion & archive', path: '/(student)/completion' },
} as const;

export default function GuideDetailScreen({ guest }: { guest?: {
  id: string;
  back: () => void;
  browseCompanies: () => void;
  onRestricted: (action: string) => void;
} } = {}) {
  const { colors, isDark } = useTheme();
  const params = useLocalSearchParams<{ id: string }>();
  const id = guest?.id ?? params.id;
  const guide = id ? guideContents[id] : null;
  const action = id && Object.hasOwn(guideActions, id) ? guideActions[id as keyof typeof guideActions] : null;

  if (!guide) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />
        <View style={styles.header}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Go back" onPress={() => guest ? guest.back() : router.back()} style={styles.backButton}>
            <Ionicons name="arrow-back-outline" size={24} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>Guide Not Found</Text>
          <View style={styles.headerRight} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />

      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Go back" onPress={() => guest ? guest.back() : router.back()} style={styles.backButton}>
          <Ionicons name="arrow-back-outline" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
          {guide.title}
        </Text>
        <View style={styles.headerRight} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
      >
        {/* Guide Header */}
        <View style={[styles.guideHeader, { backgroundColor: colors.card }]}>
          <View style={[styles.guideIcon, { backgroundColor: `${colors.primary}15` }]}>
            <Ionicons name={guide.icon} size={40} color={colors.accent} />
          </View>
          <Text style={[styles.guideTitle, { color: colors.textPrimary }]}>{guide.title}</Text>
          <Text style={[styles.guideSubtitle, { color: colors.textSecondary }]}>
            Step-by-step guide to help you navigate the app
          </Text>
        </View>

        {/* Sections */}
        {guide.sections.map((section, index) => (
          <View
            key={index}
            style={[
              styles.sectionCard,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={styles.sectionHeader}>
              {section.icon && (
                <Ionicons name={section.icon} size={22} color={colors.accent} />
              )}
              <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                {section.title}
              </Text>
            </View>
            <View style={[styles.sectionDivider, { backgroundColor: colors.border }]} />
            <Text style={[styles.sectionContent, { color: colors.textSecondary }]}>
              {section.content}
            </Text>
          </View>
        ))}

        {action && <TouchableOpacity accessibilityRole="button"
          style={{ backgroundColor: colors.accent, borderRadius: 12, minHeight: 48, padding: 12, alignItems: 'center', justifyContent: 'center' }}
          onPress={() => {
            if (!guest) router.push(action.path);
            else if (id === '2') guest.browseCompanies();
            else guest.onRestricted(action.label);
          }}>
          <Text style={{ color: colors.onAccent, fontWeight: '700' }}>{action.label}</Text>
        </TouchableOpacity>}
        <View style={styles.footerSpacer} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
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
    flex: 1,
  },
  headerRight: {
    width: 32,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 30,
  },
  guideHeader: {
    borderRadius: 16,
    padding: 24,
    alignItems: "center",
    marginBottom: 20,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  guideIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 12,
  },
  guideTitle: {
    fontSize: 22,
    fontWeight: "700",
  },
  guideSubtitle: {
    fontSize: 14,
    textAlign: "center",
    marginTop: 4,
    opacity: 0.7,
  },
  sectionCard: {
    borderRadius: 16,
    padding: 18,
    marginBottom: 16,
    borderWidth: 1,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  sectionTitle: {
    flex: 1,
    flexShrink: 1,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
  },
  sectionDivider: {
    height: 1,
    marginVertical: 10,
  },
  sectionContent: {
    fontSize: 14,
    lineHeight: 24,
  },
  footerSpacer: {
    height: 20,
  },
});
