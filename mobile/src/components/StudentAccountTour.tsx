import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { useTheme } from '../context/ThemeContext'
import { useScrollContext } from '../context/ScrollContext'

const steps = [
  { number: 1, target: 'documents', title: 'Prepare your documents', detail: 'Upload your résumé and application letter. Open Documents to check their approval status.' },
  { number: 2, target: 'company', title: 'Find a company and apply', detail: 'Browse companies accepting interns. Open Applications to track your Letter of Intent, the company’s decision, and pre-deployment requirements.' },
  { number: 3, target: 'attendance', title: 'Record attendance and journals', detail: 'Once your approved start date arrives, use Attendance / DTR to record your time.' },
  { number: 3, target: 'journals', title: 'Record attendance and journals', detail: 'Open Weekly Journals to submit your weekly report after your internship starts.' },
  { number: 4, target: 'notifications', title: 'Check notifications', detail: 'Open an alert to see what changed and where to act.' },
  { number: 5, target: 'profile', title: 'Update your profile', detail: 'Open Profile, then Edit profile to review and update your contact details.' },
] as const

const guestSteps = [
  { number: 1, target: 'company', title: 'Find a company', detail: 'Browse available placements and check their remaining slots.' },
  { number: 2, target: 'documents', title: 'Upload Document', detail: 'Upload Document opens after you sign in with your student account.' },
  { number: 3, target: 'applications', title: 'Applications', detail: 'Sign in to track your own application.' },
] as const

type Target = typeof steps[number]['target'] | typeof guestSteps[number]['target']

type ViewRef = RefObject<View | null>
type TourProps = {
  scroll: RefObject<ScrollView | null>
  content: ViewRef
  targets: Record<Target, ViewRef>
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

const HALO = 4
const SHEET_GAP = 10

function Spotlight({ scroll, content, targets, scrollY, contentHeight, guest, close }: TourProps & { close: () => void }) {
  const { colors } = useTheme()
  const { setTourActive } = useScrollContext()
  const insets = useSafeAreaInsets()
  const [step, setStep] = useState(0)
  const [area, setArea] = useState({ width: 0, height: 0 })
  const [cardHeight, setCardHeight] = useState(0)
  const [measurement, setMeasurement] = useState<(Box & { step: number }) | null>(null)
  const closeRef = useRef(close)
  closeRef.current = close
  const tour = guest ? guestSteps : steps
  const { number, target: targetName, title, detail } = tour[step]
  const focus = targets[targetName]
  const last = step === tour.length - 1
  const totalSteps = tour[tour.length - 1].number
  const visibleBottom = area.height - cardHeight - SHEET_GAP - insets.bottom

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
      <View style={[styles.sheet, { maxHeight: area.height ? Math.max(132, area.height * .49) : undefined, marginBottom: Math.max(10, insets.bottom), backgroundColor: colors.card, borderColor: colors.border }]}
        onLayout={event => setCardHeight(event.nativeEvent.layout.height)}>
        <ScrollView bounces={false} style={styles.instructionScroll} contentContainerStyle={styles.copy}>
          <Text style={{ color: colors.accent, fontWeight: '700' }} accessibilityLiveRegion="polite">Step {number} of {totalSteps}</Text>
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
  ring: { position: 'absolute', borderColor: '#FFC629', borderWidth: 3, borderRadius: 20 },
  sheet: { width: '94%', maxWidth: 560, alignSelf: 'center', borderWidth: 1, borderRadius: 24, padding: 16, gap: 12 },
  instructionScroll: { flexGrow: 0, flexShrink: 1 },
  copy: { gap: 6 },
  title: { fontSize: 21, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center' },
})
