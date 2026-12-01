import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { StudentCompanyCard, studentCompanyGrid } from '../src/components/StudentCompanyCard'
import { router, useFocusEffect } from 'expo-router'
import { keepGuestPreviewOpen } from '../src/services/api'
import { API_URL } from '../src/config/env'
import type { PublicCompany, PublicDirectory } from '../src/constants/studentDemo'
import { useTheme } from '../src/context/ThemeContext'

export default function GuestScreen() {
  const { colors } = useTheme()
  const insets = useSafeAreaInsets()
  const [selected, setSelected] = useState<PublicCompany | null>(null)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [offsets, setOffsets] = useState([0])
  const [refresh, setRefresh] = useState(0)
  const [directory, setDirectory] = useState<PublicDirectory | null>(null)
  const [error, setError] = useState(false)
  const offset = offsets[offsets.length - 1]

  useFocusEffect(useCallback(() => keepGuestPreviewOpen(), []))

  useEffect(() => {
    const controller = new AbortController()
    const path = `/companies/public-directory?q=${encodeURIComponent(query)}&offset=${offset}`
    void fetch(API_URL + path, { credentials: 'omit', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Directory unavailable')
      const page: PublicDirectory = await response.json()
      if (!controller.signal.aborted) setDirectory(page)
    }).catch(() => {
      if (!controller.signal.aborted) setError(true)
    })
    return () => controller.abort()
  }, [query, offset, refresh])

  function load(nextQuery: string, nextOffsets: number[]) {
    setDirectory(null)
    setError(false)
    setQuery(nextQuery)
    setOffsets(nextOffsets)
    setRefresh(value => value + 1)
  }

  const button = (label: string, onPress: () => void, primary = false) => <GuestButton label={label} onPress={onPress} primary={primary} />

  const heading = { color: colors.textPrimary, fontWeight: '700' as const }
  const text = { color: colors.textSecondary }
  const companyDetails = selected ? [
    ['Industry', selected.industry],
    ['Address', selected.address],
    ['USTP coverage', selected.ustp_coverage],
    ['Available slots', String(selected.remaining_slots)],
    ['MOA status', 'Valid'],
  ] : []
  return <SafeAreaView style={[styles.root, { backgroundColor: colors.background }]}>
    <View style={[styles.header, { borderColor: colors.border }]}>
      <GuestButton label="Back to sign in" onPress={() => router.dismissTo('/(auth)/login')} />
      <Text accessibilityRole="header" style={[styles.title, heading]}>Available companies</Text>
    </View>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={text}>Browse companies accepting interns this term.</Text>
      <Text style={heading}>Company name</Text>
      <TextInput accessibilityLabel="Company name" returnKeyType="search" maxLength={100} value={search}
        onChangeText={setSearch} onSubmitEditing={() => load(search.trim(), [0])}
        style={[styles.input, { borderColor: colors.border, backgroundColor: colors.card, color: colors.textPrimary }]} />
      <View style={styles.actions}>
        {button('Search', () => load(search.trim(), [0]), true)}
        {!!query && button('Clear', () => { setSearch(''); load('', [0]) })}
      </View>
      {error ? <View style={styles.state}>
        <Text accessibilityRole="alert" style={text}>The company directory could not load.</Text>
        {button('Try again', () => load(query, offsets))}
      </View> : !directory ? <ActivityIndicator accessibilityLabel="Loading available companies" color={colors.accent} />
        : <>
          <Text style={text}>AY {directory.academic_year} · Semester {directory.semester}</Text>
          {!directory.items.length && <Text accessibilityLiveRegion="polite" style={text}>{query ? 'No available companies match your search.' : 'No companies are accepting interns right now.'}</Text>}
          <View style={studentCompanyGrid}>{directory.items.map(company => <StudentCompanyCard key={company.id}
            name={company.name} industry={company.industry} availability={slotLabel(company)} actionLabel="Company details"
            onOpen={() => { Keyboard.dismiss(); setSelected(company) }} />)}</View>
          <View style={styles.actions}>
            {offsets.length > 1 && button('Previous', () => load(query, offsets.slice(0, -1)))}
            {directory.next_offset !== null && button('Next', () => load(query, [...offsets, directory.next_offset!]))}
          </View>
        </>}
    </ScrollView>
    {selected && <Modal visible transparent animationType="fade" onRequestClose={() => setSelected(null)}>
      <View style={[styles.modalOverlay, { paddingTop: Math.max(16, insets.top), paddingBottom: Math.max(16, insets.bottom) }]}>
        <View accessibilityViewIsModal onAccessibilityEscape={() => setSelected(null)}
          style={[styles.modalPanel, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <ScrollView contentContainerStyle={styles.modalContent}>
            <Text accessibilityRole="header" style={[styles.title, heading]}>{selected.name}</Text>
            {companyDetails.map(([label, value]) => value && <View key={label} style={styles.detail}>
              <Text style={heading}>{label}</Text>
              <Text style={text}>{value}</Text>
            </View>)}
          </ScrollView>
          <View style={[styles.modalFooter, { borderColor: colors.border }]}>
            <GuestButton label="Close" onPress={() => setSelected(null)} />
          </View>
        </View>
      </View>
    </Modal>}
  </SafeAreaView>
}

function GuestButton({ label, onPress, primary = false }: { label: string; onPress: () => void; primary?: boolean }) {
  const { colors } = useTheme()
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[styles.button, { backgroundColor: primary ? colors.accent : colors.accentMuted }]}>
    <Text style={{ color: primary ? colors.onAccent : colors.accent, fontWeight: '700' }}>{label}</Text>
  </Pressable>
}

function slotLabel(company: PublicCompany) {
  return `${company.remaining_slots} ${company.remaining_slots === 1 ? 'slot' : 'slots'} available`
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1 },
  content: { padding: 16, paddingBottom: 24, gap: 12 },
  title: { fontSize: 24 },
  modalOverlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16, backgroundColor: '#00000088' },
  modalPanel: { width: '100%', maxWidth: 520, maxHeight: '90%', borderRadius: 18, borderWidth: 1, overflow: 'hidden' },
  modalContent: { padding: 16, gap: 12 },
  modalFooter: { alignItems: 'flex-end', borderTopWidth: 1, paddingHorizontal: 16, paddingVertical: 12 },
  detail: { gap: 2 },
  input: { borderWidth: 1, minHeight: 48, borderRadius: 10, paddingHorizontal: 12 },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, alignSelf: 'flex-start' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  state: { gap: 8 },
})
