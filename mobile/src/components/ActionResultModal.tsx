import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import { AccessibilityInfo, Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';

type ResultAction = { label: string; onPress: () => void };
export type ActionResult = {
  title: string;
  detail?: string;
  nextStep?: string;
  status?: 'verified' | 'pending' | 'rejected';
  action?: ResultAction;
  secondary?: ResultAction[];
};

const appearance = {
  verified: { icon: 'checkmark', background: '#E3F5EC', color: '#126348' },
  pending: { icon: 'time-outline', background: '#FFF0C7', color: '#735100' },
  rejected: { icon: 'close', background: '#FCE9E9', color: '#A62532' },
} as const;

type ResultProps = { result: ActionResult; close: () => void };

export function ActionResultModal({ result, close }: ResultProps) {
  return <Modal transparent visible onRequestClose={close}>
    <ActionResultContent result={result} close={close} />
  </Modal>;
}

export function ActionResultContent({ result, close, embedded = false }: ResultProps & { embedded?: boolean }) {
  const { colors } = useTheme();
  const progress = useRef(new Animated.Value(0)).current;
  const style = appearance[result.status ?? 'verified'];

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(reduced => {
      if (!mounted) return;
      if (reduced) progress.setValue(1);
      else Animated.timing(progress, { toValue: 1, duration: 210, useNativeDriver: true }).start();
    }).catch(() => { if (mounted) progress.setValue(1); });
    return () => { mounted = false; progress.stopAnimation(); };
  }, [progress]);

  useEffect(() => { AccessibilityInfo.announceForAccessibility(result.title); }, [result.title]);

  function act(action?: ResultAction) {
    close();
    action?.onPress();
  }

  const content = <>
          <View accessible={false} style={[styles.icon, { backgroundColor: style.background }]}>
            <Ionicons name={style.icon} size={30} color={style.color} />
          </View>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.textPrimary }]}>{result.title}</Text>
          {!!result.detail && <Text style={[styles.copy, { color: colors.textSecondary }]}>{result.detail}</Text>}
          {!!result.nextStep && <Text style={[styles.copy, { color: colors.textSecondary }]}>{result.nextStep}</Text>}
          <Pressable accessibilityRole="button" onPress={() => act(result.action)} style={[styles.action, { backgroundColor: colors.accent }]}>
            <Text style={[styles.buttonText, { color: colors.onAccent }]}>{result.action?.label ?? 'Done'}</Text>
          </Pressable>
          {result.secondary?.map(action => <Pressable key={action.label} accessibilityRole="button" onPress={() => act(action)} style={styles.secondary}>
            <Text style={[styles.buttonText, { color: colors.textPrimary }]}>{action.label}</Text>
          </Pressable>)}
  </>;

  return <View style={embedded ? styles.embedded : styles.backdrop}>
    <Animated.View accessibilityViewIsModal style={[styles.card, embedded && styles.embeddedCard, { backgroundColor: colors.card, opacity: progress,
      transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) },
        { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] }) }],
    }]}>
      {embedded ? <View style={styles.content}>{content}</View>
        : <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>{content}</ScrollView>}
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, backgroundColor: 'rgba(9,10,35,0.58)' },
  card: { width: '100%', maxWidth: 440, maxHeight: '90%', borderRadius: 20 },
  embedded: { alignItems: 'center' },
  embeddedCard: { maxHeight: undefined },
  content: { padding: 24, gap: 10 },
  icon: { alignSelf: 'center', alignItems: 'center', justifyContent: 'center', width: 58, height: 58, borderRadius: 29 },
  title: { fontSize: 21, fontWeight: '700', textAlign: 'center' },
  copy: { fontSize: 15, textAlign: 'center', lineHeight: 22 },
  action: { marginTop: 8, minHeight: 48, borderRadius: 12, padding: 12, justifyContent: 'center' },
  secondary: { minHeight: 44, padding: 8, justifyContent: 'center' },
  buttonText: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
});
