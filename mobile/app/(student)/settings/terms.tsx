// app/(student)/settings/terms.tsx
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { useTheme } from "../../../src/context/ThemeContext";
import { aimsPolicies, type PolicyKind } from "../../../src/constants/aimsPolicies";

export default function TermsScreen({
  kind = "terms", publicAccess = false, onBack = () => router.back(),
}: { kind?: PolicyKind; publicAccess?: boolean; onBack?: () => void } = {}) {
  const { colors, isDark } = useTheme();
  const policy = aimsPolicies[kind];

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={isDark ? "light" : "dark"} backgroundColor={colors.background} />

      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Go back" onPress={onBack} style={styles.backButton}>
          <Ionicons name="arrow-back-outline" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.textPrimary }]}>
          {policy.title}
        </Text>
        <View style={styles.headerRight} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
      >
        <View style={[styles.card, { backgroundColor: colors.card }]}>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {policy.title}
          </Text>
          <Text style={[styles.lastUpdated, { color: colors.textSecondary }]}>
            Updated {policy.updated}
          </Text>

          <View style={[styles.divider, { backgroundColor: colors.border }]} />

          {policy.sections.map(section => (
            <View key={section.title}>
              <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                {section.title}
              </Text>
              <Text selectable style={[styles.bodyText, { color: colors.textSecondary }]}>
                {section.body}
              </Text>
            </View>
          ))}

          {kind === 'terms' && <TouchableOpacity accessibilityRole="link" accessibilityLabel="Read the privacy policy" onPress={() => router.push(publicAccess ? '/(auth)/privacy-policy' : '/(student)/settings/privacy-policy')} style={styles.resourceLink}>
            <Text style={[styles.resourceLinkText, { color: colors.accent }]}>Read the Privacy Policy</Text>
          </TouchableOpacity>}
          {kind === 'terms' && !publicAccess && <TouchableOpacity accessibilityRole="link" accessibilityLabel="Open help and support" onPress={() => router.push('/(student)/settings/help-support')} style={styles.resourceLink}>
            <Text style={[styles.resourceLinkText, { color: colors.accent }]}>Help & support</Text>
          </TouchableOpacity>}

          <View style={[styles.divider, { backgroundColor: colors.border }]} />

          <Text style={[styles.footerText, { color: colors.textSecondary }]}>
            AIMS · CITC · USTP Cagayan de Oro
          </Text>
        </View>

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
    width: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 20,
    fontWeight: "700",
  },
  headerRight: {
    width: 44,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 30,
  },
  card: {
    borderRadius: 16,
    padding: 20,
    shadowColor: "#000000",
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  title: {
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 4,
  },
  lastUpdated: {
    fontSize: 13,
    marginBottom: 16,
  },
  divider: {
    height: 1,
    marginVertical: 16,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: "600",
    marginTop: 16,
    marginBottom: 8,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 22,
    marginBottom: 4,
  },
  footerText: {
    fontSize: 12,
    textAlign: "center",
    marginTop: 8,
    opacity: 0.7,
  },
  resourceLink: {
    minHeight: 44,
    justifyContent: "center",
    marginTop: 8,
  },
  resourceLinkText: {
    fontSize: 14,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  footerSpacer: {
    height: 20,
  },
});
