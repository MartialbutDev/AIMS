import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { useTheme } from '../context/ThemeContext'

export function StudentCompanyCard({ name, industry, availability, actionLabel, onOpen }: {
  name: string
  industry?: string | null
  availability: string
  actionLabel?: string
  onOpen: () => void
}) {
  const { colors } = useTheme()
  return <TouchableOpacity accessibilityRole="button" onPress={onOpen}
    style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
    <View style={[styles.avatar, { backgroundColor: colors.surfaceSecondary }]}>
      <Text style={[styles.initial, { color: colors.accent }]}>{name.charAt(0)}</Text>
    </View>
    <Text style={[styles.name, { color: colors.textPrimary }]}>{name}</Text>
    {!!industry && <Text style={[styles.industry, { color: colors.textSecondary }]}>{industry}</Text>}
    <Text style={[styles.availability, { color: colors.textSecondary }]}>{availability}</Text>
    {actionLabel && <Text style={[styles.action, { color: colors.accent }]}>{actionLabel}</Text>}
  </TouchableOpacity>
}

export const studentCompanyGrid = { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' } as const

const styles = StyleSheet.create({
  card: { width: '48%', borderRadius: 12, padding: 14, alignItems: 'center', borderWidth: 1, marginBottom: 12 },
  avatar: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center', marginBottom: 8 },
  initial: { fontSize: 18, fontWeight: '700' },
  name: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  industry: { fontSize: 12, marginTop: 2, textAlign: 'center' },
  availability: { fontSize: 12, marginTop: 8, textAlign: 'center' },
  action: { fontSize: 13, fontWeight: '700', marginTop: 8, textAlign: 'center' },
})
