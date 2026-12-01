import type { Ref } from 'react'
import { StyleSheet, View } from 'react-native'
import { useTheme } from '../../context/ThemeContext'
import QuickActionCard from './QuickActionCard'
import SectionHeader from './SectionHeader'

const actions = [
  { key: 'company', label: 'Find a company', subtitle: 'Browse internship partners', icon: 'briefcase-outline' },
  { key: 'documents', label: 'Upload Document', subtitle: 'Submit requirements', icon: 'document-text-outline', color: '#0EA5E9' },
  { key: 'attendance', label: 'Submit DTR', subtitle: 'Log your daily time', icon: 'calendar-outline', color: '#10B981' },
  { key: 'journals', label: 'Weekly Journal', subtitle: 'Submit your journal', icon: 'book-outline', color: '#F59E0B' },
] as const

export type StudentQuickAction = typeof actions[number]['key']

export function StudentQuickActions({ onAction, guest = false, companyRef, documentsRef }: {
  onAction: (key: StudentQuickAction, label: string) => void
  guest?: boolean
  companyRef?: Ref<View>
  documentsRef?: Ref<View>
}) {
  const { colors } = useTheme()
  return <>
    <SectionHeader title="Quick Actions" />
    <View style={styles.grid}>
      {actions.map(action => <QuickActionCard key={action.key} icon={action.icon} label={action.label}
        subtitle={action.subtitle} color={'color' in action ? action.color : colors.accent}
        anchorRef={action.key === 'company' ? companyRef : action.key === 'documents' ? documentsRef : undefined}
        requiresSignIn={guest && action.key !== 'company'} onPress={() => onAction(action.key, action.label)} />)}
    </View>
  </>
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12, marginTop: 16 },
})
