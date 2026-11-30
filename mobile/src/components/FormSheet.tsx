import { Ionicons } from '@expo/vector-icons'
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useTheme } from '../context/ThemeContext'

export function FormSheet({ title, busy = false, close, children }: {
  title: string
  busy?: boolean
  close: () => void
  children: ReactNode
}) {
  const { colors } = useTheme()
  return <Modal animationType="none" onRequestClose={() => { if (!busy) close() }}>
    <SafeAreaView accessibilityViewIsModal style={[styles.root, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.root}>
        <View style={[styles.header, { borderColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.textPrimary }]}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close form" onPress={close} disabled={busy}
            style={[styles.close, { backgroundColor: colors.card, opacity: busy ? 0.5 : 1 }]}>
            <Ionicons name="close" size={22} color={colors.textPrimary} />
          </Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { paddingHorizontal: 20, paddingVertical: 8, borderBottomWidth: 1, gap: 12, flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1, fontSize: 20, fontWeight: '700' },
  close: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  body: { gap: 12, width: '100%', alignSelf: 'center', maxWidth: 600, padding: 20 },
})
