import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import Svg, { Path } from 'react-native-svg'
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

const SHEET_GAP = 10
const OUTLINE_WIDTH = 2

function roundedTargetPath({ x, y, width, height }: Box, radius: number) {
  const right = x + width
  const bottom = y + height
  const r = Math.min(radius, width / 2, height / 2)
  return `M ${x + r} ${y} H ${right - r} A ${r} ${r} 0 0 1 ${right} ${y + r} V ${bottom - r}
    A ${r} ${r} 0 0 1 ${right - r} ${bottom} H ${x + r} A ${r} ${r} 0 0 1 ${x} ${bottom - r}
    V ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`
}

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
  const sheetMargin = Math.max(SHEET_GAP, insets.bottom)
  const visibleBottom = area.height - cardHeight - sheetMargin - SHEET_GAP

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
        const center = Math.max(OUTLINE_WIDTH, (visibleBottom - height) / 2)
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
  const top = target ? target.y - scrollY : 0
  const highlight = target && top >= 0 && top + target.height <= visibleBottom
    ? roundedTargetPath({ ...target, y: top }, targetName === 'notifications' || targetName === 'profile' ? 20 : 16)
    : ''
  const screen = `M 0 0 H ${area.width} V ${area.height} H 0 Z`

  return (
    <View style={styles.overlay} accessibilityViewIsModal onAccessibilityEscape={close}
      onLayout={event => { const { width, height } = event.nativeEvent.layout; setArea(previous => width === previous.width && height === previous.height ? previous : { width, height }); }}>
      {area.width > 0 && area.height > 0 && <Svg pointerEvents="none" style={StyleSheet.absoluteFill}
        width={area.width} height={area.height}>
        <Path d={`${screen} ${highlight}`} fill="#090a1f" fillOpacity={0.68} fillRule="evenodd" />
        {highlight ? <Path d={highlight} fill="none" stroke="#FFC629" strokeWidth={OUTLINE_WIDTH} /> : null}
      </Svg>}
      <View style={[styles.sheet, { maxHeight: area.height ? Math.max(132, area.height * .49) : undefined, marginBottom: sheetMargin, backgroundColor: colors.card, borderColor: colors.border }]}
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
  sheet: { width: '94%', maxWidth: 560, alignSelf: 'center', borderWidth: 1, borderRadius: 24, padding: 16, gap: 12 },
  instructionScroll: { flexGrow: 0, flexShrink: 1 },
  copy: { gap: 6 },
  title: { fontSize: 21, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center' },
})
