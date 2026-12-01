import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { useTheme } from '../context/ThemeContext'
import { useScrollContext } from '../context/ScrollContext'

const steps = [
  ['Find a company', 'Tap Find a company under Quick Actions to browse available placements and check their remaining slots.'],
  ['Upload Document', 'Tap Upload Document under Quick Actions to add your résumé or application letter. Check its review status in Documents.'],
  ['Applications', 'Track your Letter of Intent and the company’s decision. After acceptance, check your pre-deployment requirements and confirmed start date.'],
] as const

type ViewRef = RefObject<View | null>
type TourProps = {
  scroll: RefObject<ScrollView | null>
  content: ViewRef
  company: ViewRef
  documents: ViewRef
  applications: ViewRef
  scrollY: number
  contentHeight: number
  guest?: boolean
  guestReplay?: boolean
  onGuestClose?: () => void
  onClose?: () => void
}
type Box = { x: number; y: number; width: number; height: number }
const seenInProcess = new Set<string>()

export function StudentAccountTour({ guest = false, guestReplay, onGuestClose, onClose, ...layout }: TourProps) {
  const params = useLocalSearchParams<{ tour?: string }>()
  const replay = guest ? guestReplay : params.tour === '1'
  const [openKey, setOpenKey] = useState<string | null>(null)
  const accountKey = useRef<string | null>(null)
  const dismissed = useRef(false)

  useFocusEffect(useCallback(() => {
    if (guest) return
    let active = true
    async function check() {
      try {
        const [token, rawUser] = await Promise.all([
          SecureStore.getItemAsync('access_token'),
          SecureStore.getItemAsync('user'),
        ])
        if (!active || !token || !rawUser) return
        const id: unknown = JSON.parse(rawUser)?.id
        if (typeof id !== 'string' || !id) return
        const key = `@AIMS_student_tour_v1:${id}`
        accountKey.current = key
        if (dismissed.current) {
          seenInProcess.add(key)
          void AsyncStorage.setItem(key, 'seen').catch(() => {})
          return
        }
        if (!seenInProcess.has(key) && await AsyncStorage.getItem(key) !== 'seen' && active && !dismissed.current && !seenInProcess.has(key)) {
          setOpenKey(key)
        }
      } catch {
        // A tutorial preference must never block the dashboard.
      }
    }
    void check()
    return () => { active = false }
  }, [guest]))

  function close() {
    dismissed.current = true
    onClose?.()
    const key = openKey || accountKey.current
    if (key) {
      seenInProcess.add(key)
      void AsyncStorage.setItem(key, 'seen').catch(() => {})
    }
    setOpenKey(null)
    if (replay) {
      if (guest) onGuestClose?.()
      else router.setParams({ tour: undefined })
    }
  }

  if (!openKey && !replay) return null
  return <Spotlight {...layout} guest={guest} close={close} />
}

const guestDetails = [
  steps[0][1],
  'Upload Document opens after you sign in with your student account.',
  'Open Applications to find where you’ll track your placement. Sign in to view your own application.',
] as const

const HALO = 4
const SHEET_GAP = 10

function Spotlight({ scroll, content, company, documents, applications, scrollY, contentHeight, guest, close }: TourProps & { close: () => void }) {
  const { colors } = useTheme()
  const { setTourActive } = useScrollContext()
  const insets = useSafeAreaInsets()
  const [step, setStep] = useState(0)
  const [area, setArea] = useState({ width: 0, height: 0 })
  const [cardHeight, setCardHeight] = useState(0)
  const [measurement, setMeasurement] = useState<(Box & { step: number }) | null>(null)
  const closeRef = useRef(close)
  closeRef.current = close
  const focus = [company, documents, applications][step]
  const [title, signedInDetail] = steps[step]
  const detail = guest ? guestDetails[step] : signedInDetail
  const last = step === steps.length - 1
  const visibleBottom = area.height - cardHeight - SHEET_GAP

  useFocusEffect(useCallback(() => {
    setTourActive(true)
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current()
      return true
    })
    return () => {
      back.remove()
      setTourActive(false)
    }
  }, [setTourActive]))

  useEffect(() => {
    if (!area.width || !cardHeight || !contentHeight) return
    let active = true
    const frame = requestAnimationFrame(() => {
      const target = focus.current, container = content.current
      if (!target || !container) return
      target.measureLayout(container, (x, y, width, height) => {
        if (!active || width <= 0 || height <= 0) return
        const maxOffset = Math.max(0, contentHeight - area.height)
        const center = Math.max(HALO, (visibleBottom - height) / 2)
        const offset = Math.max(0, Math.min(y - center, maxOffset))
        setMeasurement({ step, x, y, width, height })
        scroll.current?.scrollTo({ y: offset, animated: false })
      }, () => { if (active) setMeasurement(null) })
    })
    return () => { active = false; cancelAnimationFrame(frame) }
  }, [area.width, area.height, cardHeight, content, contentHeight, focus, scroll, step, visibleBottom])

  // The anchor and the overlay are in the same dashboard view. The scroll event gives
  // the actual offset, including any clamp at the top or bottom of the list.
  const target = measurement?.step === step ? measurement : null
  const top = target ? target.y - scrollY - HALO : 0
  const box = target && top >= 0 && top + target.height + HALO * 2 <= visibleBottom
    ? { x: Math.max(0, target.x - HALO), y: top,
        width: Math.min(area.width, target.x + target.width + HALO) - Math.max(0, target.x - HALO),
        height: target.height + HALO * 2 }
    : null

  const dim = (style: { top?: number; left?: number; right?: number; bottom?: number; width?: number; height?: number }) =>
    <View style={[styles.dim, style]} pointerEvents="none" />

  return (
    <View style={styles.overlay} accessibilityViewIsModal onAccessibilityEscape={close}
      onLayout={event => { const { width, height } = event.nativeEvent.layout; setArea(previous => width === previous.width && height === previous.height ? previous : { width, height }); }}>
      {box ? <>
        {dim({ top: 0, left: 0, right: 0, height: box.y })}
        {dim({ top: box.y + box.height, left: 0, right: 0, bottom: 0 })}
        {dim({ top: box.y, left: 0, width: box.x, height: box.height })}
        {dim({ top: box.y, left: box.x + box.width, right: 0, height: box.height })}
        <View pointerEvents="none" style={[styles.ring, { left: box.x, top: box.y, width: box.width, height: box.height }]} />
      </> : dim({ top: 0, left: 0, right: 0, bottom: 0 })}
      <View style={[styles.sheet, { maxHeight: area.height ? Math.max(132, area.height * .49) : undefined, paddingBottom: Math.max(14, insets.bottom), backgroundColor: colors.card, borderColor: colors.border }]}
        onLayout={event => setCardHeight(event.nativeEvent.layout.height)}>
        <ScrollView bounces={false} style={styles.instructionScroll} contentContainerStyle={styles.copy}>
          <Text style={{ color: colors.accent, fontWeight: '700' }} accessibilityLiveRegion="polite">Step {step + 1} of {steps.length}</Text>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.textPrimary }]}>{title}</Text>
          <Text style={{ color: colors.textSecondary }}>{detail}</Text>
        </ScrollView>
        <View style={styles.actions}>
          <TourButton label="Skip" onPress={close} />
          {step > 0 && <TourButton label="← Back" onPress={() => setStep(step - 1)} />}
          <TourButton primary label={last ? 'Done' : 'Next →'} onPress={() => last ? close() : setStep(step + 1)} />
        </View>
      </View>
    </View>
  )
}

function TourButton({ label, onPress, primary }: { label: string; onPress: () => void; primary?: boolean }) {
  const { colors } = useTheme()
  return <Pressable accessibilityRole="button" onPress={onPress} style={[styles.button, { backgroundColor: primary ? colors.accent : colors.accentMuted }]}>
    <Text style={{ color: primary ? colors.onAccent : colors.accent, fontWeight: '700' }}>{label}</Text>
  </Pressable>
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 10, justifyContent: 'flex-end' },
  dim: { position: 'absolute', backgroundColor: 'rgba(9,10,31,0.68)' },
  ring: { position: 'absolute', borderColor: '#FFC629', borderWidth: 3, borderRadius: 16 },
  sheet: { width: '100%', maxWidth: 560, alignSelf: 'center', borderWidth: 1, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, gap: 12 },
  instructionScroll: { flexGrow: 0, flexShrink: 1 },
  copy: { gap: 6 },
  title: { fontSize: 21, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center' },
})
