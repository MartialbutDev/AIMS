// src/components/navigation/FloatingBottomTabBar.tsx
import { Ionicons } from "@expo/vector-icons";
import { router, usePathname } from "expo-router";
import { useRef, useState } from "react";
import { MotiView } from "moti";
import { StyleSheet, Text, TouchableOpacity, View, Animated, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "../../context/ThemeContext";
import { useNotificationRefresh } from "../../hooks/useNotificationRefresh";
import { notificationService } from "../../services/notification.service";

// ✅ Custom colors
const LIGHT_MODE_ACTIVE = "#000080"; // Navy Blue
const DARK_MODE_ACTIVE = "#FFC629";  // Yellow/Gold

interface TabItem {
  name: string;
  icon: keyof typeof Ionicons.glyphMap;
  route: string;
  label: string;
}

const tabs: TabItem[] = [
  { name: "home", icon: "home-outline", route: "/(student)/dashboard", label: "Home" },
  { name: "applications", icon: "briefcase-outline", route: "/(student)/applications", label: "Applications" },
  { name: "documents", icon: "document-text-outline", route: "/(student)/documents", label: "Documents" },
  { name: "dtr", icon: "calendar-outline", route: "/(student)/dtr", label: "DTR" },
  { name: "more", icon: "menu-outline", route: "/(student)/settings", label: "More" },
];

interface FloatingBottomTabBarProps {
  activeTab?: string;
  translateY?: Animated.Value;
}

export default function FloatingBottomTabBar({ 
  activeTab, 
  translateY = new Animated.Value(0) 
}: FloatingBottomTabBarProps) {
  const pathname = usePathname();
  const [hasNewApplications, setHasNewApplications] = useState(false);
  const [hasNewAttendance, setHasNewAttendance] = useState(false);
  const activityRequest = useRef(0);

  useNotificationRefresh(async () => {
    const request = ++activityRequest.current;
    try {
      const sections = await notificationService.getActivitySections();
      if (request === activityRequest.current) {
        setHasNewApplications(Boolean(sections.applications?.unread.length || sections.acceptance_letters?.unread.length
          || sections.company_requests?.unread.length || sections.placements?.unread.length));
        setHasNewAttendance(Boolean(sections.absences?.unread.length));
      }
    } catch {
      // Keep the last known activity while the phone is offline.
    }
  });


  const getActiveTab = () => {
    if (pathname.includes("/dashboard")) return "home";
    if (pathname.includes("/applications")) return "applications";
    if (pathname.includes("/documents")) return "documents";
    if (pathname.includes("/dtr")) return "dtr";
    if (pathname.includes("/settings") || pathname.includes("/profile") || pathname.includes("/about")) return "more";
    return "home";
  };

  const currentTab = activeTab || getActiveTab();

  const handleTabPress = (tab: TabItem) => {
    if (tab.route === pathname) return;
    router.push(tab.route as any);
  };

  return <StudentTabBar currentTab={currentTab} translateY={translateY} hasNewApplications={hasNewApplications}
    hasNewAttendance={hasNewAttendance} onSelect={tab => handleTabPress(tab)} />;
}

export function StudentTabBar({ currentTab, translateY, hasNewApplications = false, hasNewAttendance = false, onSelect }: {
  currentTab: string;
  translateY?: Animated.Value;
  hasNewApplications?: boolean;
  hasNewAttendance?: boolean;
  onSelect: (tab: TabItem) => void;
}) {
  const { colors, isDark } = useTheme();
  const { width } = useWindowDimensions();
  const activeColor = isDark ? DARK_MODE_ACTIVE : LIGHT_MODE_ACTIVE;
  const stationary = useRef(new Animated.Value(0)).current;
  const offset = translateY ?? stationary;
  const animatedStyle = {
    transform: [
      {
        translateY: offset,
      },
    ],
    opacity: offset.interpolate({
      inputRange: [0, 100],
      outputRange: [1, 0],
      extrapolate: 'clamp',
    }),
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["bottom", "left", "right"]}>
      <Animated.View
        style={[
          styles.container,
          {
            marginHorizontal: width < 360 ? 8 : 16,
            backgroundColor: isDark ? colors.tabBackground : 'rgba(255,255,255,0.95)',
            borderColor: isDark ? colors.border : 'rgba(0,0,0,0.06)',
          },
          animatedStyle,
        ]}
      >
        <View style={styles.tabContainer}>
          {tabs.map((tab) => {
            const isActive = currentTab === tab.name;
            const hasNewActivity = (tab.name === "applications" && hasNewApplications) || (tab.name === "dtr" && hasNewAttendance);
            // ✅ Use activeColor (changes based on theme)
            const tabColor = isActive ? activeColor : colors.textSecondary;

            return (
              <TouchableOpacity
                key={tab.name}
                style={[styles.tabItem, isDark && isActive && { backgroundColor: colors.accentMuted }]}
                onPress={() => onSelect(tab)}
                activeOpacity={0.7}
                accessibilityLabel={hasNewActivity ? `${tab.label}, new activity` : tab.label}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
              >
                <MotiView
                  animate={{
                    scale: isActive ? 1.1 : 1,
                    translateY: isActive ? -4 : 0,
                  }}
                  transition={{ type: "spring", damping: 12, stiffness: 100 }}
                  style={styles.iconWrapper}
                >
                  <Ionicons
                    name={isActive ? tab.icon.replace("-outline", "") as any : tab.icon}
                    size={24}
                    color={tabColor}
                  />
                  {hasNewActivity && <View style={[styles.activityDot, { backgroundColor: colors.error }]} />}
                </MotiView>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                  maxFontSizeMultiplier={1.2}
                  ellipsizeMode="tail"
                  style={[
                    styles.tabLabel,
                    { color: tabColor },
                    isActive && styles.tabLabelActive,
                  ]}
                >
                  {tab.label}
                </Text>
                {isActive ? (
                  <MotiView
                    from={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ type: "spring", damping: 15 }}
                    style={[styles.activeIndicator, { backgroundColor: activeColor }]}
                  />
                ) : null}
              </TouchableOpacity>
            );
          })}
        </View>
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    backgroundColor: 'transparent',
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    pointerEvents: 'box-none',
  },
  container: {
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 24,
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
    borderWidth: 1,
    overflow: 'hidden',
    pointerEvents: 'auto',
  },
  tabContainer: {
    flexDirection: 'row',
    height: 70,
    paddingHorizontal: 4,
    paddingVertical: 8,
    backgroundColor: 'transparent',
  },
  tabItem: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    paddingHorizontal: 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
  },
  iconWrapper: {
    position: 'relative',
  },
  tabLabel: {
    width: '100%',
    flexShrink: 1,
    textAlign: 'center',
    minHeight: 14,
    fontSize: 10,
    fontWeight: '500',
    marginTop: 2,
    letterSpacing: 0,
  },
  tabLabelActive: {
    fontWeight: '600',
  },
  activeIndicator: {
    position: 'absolute',
    top: -6,
    width: 20,
    height: 3,
    borderRadius: 2,
  },
  activityDot: {
    position: 'absolute',
    top: -2,
    right: -5,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
